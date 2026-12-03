import numpy as np
import pytest

from app.audio.renderer import Event, render_pass, render_sequence
from app.audio.reverb import impulse_response
from app.core.config import SAMPLE_RATE, TARGET_PEAK

SR = SAMPLE_RATE


def rms(signal):
    return float(np.sqrt(np.mean(np.square(signal, dtype=np.float64))))


def test_impulse_matches_the_browser():
    impulse = impulse_response(44_100)
    assert len(impulse) == 79_380
    assert np.sum(np.square(impulse, dtype=np.float64)) == pytest.approx(1.0, abs=1e-5)
    # Os mesmos valores estão em frontend/tests/mixer-repeat.test.js.
    for index, value in {700: 0.0030378839, 1000: -0.0006117327, 5000: 0.0088720182, 20000: 0.0019696495}.items():
        assert float(impulse[index]) == pytest.approx(value, abs=1e-8)


def test_dry_by_default_and_zero_reverb_is_identical():
    dry = render_pass([Event(0.0, "C4", 0.5, "piano")], 1.0)
    zero = render_pass([Event(0.0, "C4", 0.5, "piano", 1.0, 0.0)], 1.0)
    np.testing.assert_array_equal(dry, zero)


def test_reverb_adds_a_tail_after_the_note_and_grows_with_the_amount():
    tails = [rms(render_pass([Event(0.0, "D#4", 0.1, "drums", 1.0, amount)], 3.0)[int(1.1 * SR):int(1.5 * SR)])
             for amount in (0.0, 0.3, 1.0)]
    assert tails[0] < 1e-4 < tails[1] < tails[2]
    assert tails[2] / tails[1] == pytest.approx(1 / 0.3, rel=0.05)


def test_reverb_only_affects_the_chosen_instrument_and_follows_its_volume():
    piano = Event(0.0, "C4", 0.5, "piano")
    muted = Event(0.0, "C4", 0.5, "lofi", 0.0, 1.0)
    alone = render_pass([piano], 1.0)
    both = render_pass([piano, muted], 1.0)  # a nota muda só reserva espaço para a própria cauda
    np.testing.assert_array_equal(both[:len(alone)], alone)
    assert not np.any(both[len(alone):])


def test_reverb_tail_crosses_the_loop_without_clipping():
    events = [Event(0.75, "D#4", 0.1, "drums", 1.0, 1.0)]
    out = render_sequence(events, 1.0, 4)
    assert float(np.max(np.abs(out))) <= TARGET_PEAK + 1e-6
    # Início da 2ª volta: antes do golpe dela, ouve-se a cauda da 1ª; o início do arquivo é silêncio.
    assert rms(out[int(1.5 * SR):int(1.7 * SR)]) > 1e-3 > rms(out[:int(0.2 * SR)])
    # Os picos dos golpes repetem a cada volta, sem desalinhar.
    peaks = [int(np.argmax(np.abs(out[i * SR:(i + 1) * SR]))) for i in (2, 3)]
    assert peaks[0] == pytest.approx(peaks[1], abs=2)


@pytest.mark.parametrize("value", [-0.1, 1.1])
def test_api_rejects_reverb_out_of_range(client, value):
    event = {"time": 0, "note": "C4", "duration": 0.5, "instrument": "piano", "reverb": value}
    assert client.post("/api/export", json={"length": 1.0, "events": [event]}).status_code == 422


def test_api_accepts_reverb(client):
    event = {"time": 0, "note": "C4", "duration": 0.5, "instrument": "piano", "reverb": 0.4}
    assert client.post("/api/export", json={"length": 1.0, "format": "wav", "events": [event]}).status_code == 200
