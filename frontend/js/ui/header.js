/**
 * Cabeçalho (configurações da música) + barra de edição (ferramentas, UNIR/SEPARAR,
 * apagar/limpar) + mixer.
 * Os controles escrevem na store; a store é a fonte da verdade e
 * re-sincroniza os controles (ex.: valor fora da faixa é corrigido no blur).
 */
import { BARS, BPM, DIVISIONS, FALLBACK_DIVISION, INSTRUMENTS, LOOPS, METERS, REVERB, VOLUME } from '../config.js';
import { divisionFitsMeter, toBoundedInt } from '../core/timing.js';
import { audibleVolumes } from '../core/volume.js';
import { byId, createElement } from './dom.js';
import { showToast } from './toast.js';

/** Liga um <input type=number> a uma chave numérica da store. */
function bindNumberInput(input, store, key, { MIN, MAX }) {
  input.min = String(MIN);
  input.max = String(MAX);
  input.step = '1';

  // Enquanto digita: aplica em tempo real somente valores válidos.
  input.addEventListener('input', () => {
    const raw = Number(input.value);
    const valid = input.value !== '' && Number.isInteger(raw) && raw >= MIN && raw <= MAX;
    input.classList.toggle('is-invalid', !valid);
    if (valid) store.set({ [key]: raw });
  });

  // Ao sair do campo / Enter: corrige para a faixa permitida.
  input.addEventListener('change', () => {
    const value = toBoundedInt(input.value, MIN, MAX, store.get()[key]);
    input.classList.remove('is-invalid');
    input.value = String(value);
    store.set({ [key]: value });
  });
}

/** Slider do mixer + valor em %. Duplo clique volta ao padrão. `key` = 'volumes' ou 'reverbs' na store. */
function buildSlider(store, instrument, { id, key, what, range }) {
  const slider = createElement('input', 'mixer-slider', {
    type: 'range',
    id: `${id}-${instrument.id}`,
    min: String(range.MIN),
    max: String(range.MAX),
    step: '5',
    'aria-label': `${what}: ${instrument.label}`,
    title: `${what}: ${instrument.label} (duplo clique = ${range.DEFAULT}%)`,
  });
  slider.style.accentColor = instrument.color;
  const value = createElement('span', 'mixer-value');
  const set = (percent) => store.set({ [key]: { ...store.get()[key], [instrument.id]: percent } });
  slider.addEventListener('input', () => set(Number(slider.value)));
  slider.addEventListener('dblclick', () => set(range.DEFAULT));
  const render = (percent) => {
    if (Number(slider.value) !== percent) slider.value = String(percent);
    value.textContent = `${percent}%`;
  };
  return { slider, value, render };
}

/** Botão M (mudo) ou S (solo). `key` = 'mutes' ou 'solos': lista dos instrumentos ligados. */
function buildToggle(store, instrument, { key, letter, className, title }) {
  const button = createElement('button', `mixer-toggle ${className}`, {
    type: 'button', id: `${className.replace('mixer-', '')}-${instrument.id}`, text: letter, title, 'aria-label': `${title} (${instrument.label})`,
  });
  button.addEventListener('click', () => {
    const list = store.get()[key];
    store.set({ [key]: list.includes(instrument.id) ? list.filter((id) => id !== instrument.id) : [...list, instrument.id] });
  });
  return button;
}

/** Um canal por instrumento: nome, M e S à esquerda; volume e reverb à direita. */
function buildMixer(container, store) {
  const channels = INSTRUMENTS.map((instrument) => {
    const volume = buildSlider(store, instrument, { id: 'volume', key: 'volumes', what: 'Volume', range: VOLUME });
    const reverb = buildSlider(store, instrument, { id: 'reverb', key: 'reverbs', what: 'Reverb', range: REVERB });
    const mute = buildToggle(store, instrument, {
      key: 'mutes', letter: 'M', className: 'mixer-mute', title: 'Mudo: não ouvir este instrumento (não muda o arquivo exportado)',
    });
    const solo = buildToggle(store, instrument, {
      key: 'solos', letter: 'S', className: 'mixer-solo', title: 'Solo: ouvir só este instrumento (não muda o arquivo exportado)',
    });
    const dot = createElement('span', 'mixer-dot');
    dot.style.background = instrument.color;
    const name = createElement('span', 'mixer-name', { title: instrument.label });
    name.append(dot, createElement('span', '', { text: instrument.label.split(' ')[0] }));
    const buttons = createElement('span', 'mixer-buttons');
    buttons.append(mute, solo);
    const channel = createElement('div', 'mixer-channel', { role: 'group', 'aria-label': instrument.label });
    channel.append(
      name, createElement('span', 'mixer-caption', { text: 'Volume' }), volume.slider, volume.value,
      buttons, createElement('span', 'mixer-caption', { text: 'Reverb' }), reverb.slider, reverb.value,
    );
    container.appendChild(channel);
    return { id: instrument.id, volume, reverb, mute, solo, channel };
  });

  return ({ volumes, reverbs, mutes, solos }) => {
    const audible = audibleVolumes(volumes, mutes, solos);
    for (const { id, volume, reverb, mute, solo, channel } of channels) {
      volume.render(volumes[id]);
      reverb.render(reverbs[id]);
      mute.setAttribute('aria-pressed', String(mutes.includes(id)));
      solo.setAttribute('aria-pressed', String(solos.includes(id)));
      channel.classList.toggle('is-muted', volumes[id] === 0);
      channel.classList.toggle('is-silent', audible[id] === 0);
    }
  };
}

/** Botão que abre um menu: fecha ao escolher, ao clicar fora e no Esc; setas andam pelos itens. */
function bindMenu(button, menu) {
  const setOpen = (open) => {
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector('[role=menuitem]').focus();
  };
  button.addEventListener('click', () => setOpen(menu.hidden));
  menu.addEventListener('click', (event) => {
    if (event.target.closest('[role=menuitem]')) setOpen(false);
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) setOpen(false);
  });
  menu.addEventListener('keydown', (event) => {
    const items = [...menu.querySelectorAll('[role=menuitem]')];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.stopPropagation();
      setOpen(false);
      button.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }
  });
}

/** Painel "Repetir compassos": abre com o trecho sugerido por `actions.getRepeatDefaults()`. */
function bindRepeatPanel(store, actions) {
  const button = byId('repeat-button');
  const panel = byId('repeat-panel');
  const from = byId('repeat-from');
  const to = byId('repeat-to');
  const times = byId('repeat-times');

  const setOpen = (open) => {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const suggestion = actions.getRepeatDefaults();
    from.value = String(suggestion.from);
    to.value = String(suggestion.to);
    times.value = '1';
    for (const input of [from, to, times]) input.min = '1';
    from.max = String(store.get().bars);
    to.max = String(store.get().bars);
    times.max = String(BARS.MAX);
    // Posição fixa (a barra rola para o lado em tela estreita), sem sair da janela.
    const anchor = button.getBoundingClientRect();
    panel.style.top = `${anchor.bottom + 6}px`;
    panel.style.left = `${Math.max(8, Math.min(anchor.left, window.innerWidth - panel.offsetWidth - 8))}px`;
    from.select();
  };
  button.addEventListener('click', () => setOpen(panel.hidden));
  panel.addEventListener('submit', (event) => {
    event.preventDefault();
    if (actions.onRepeat({ from: Number(from.value), to: Number(to.value), times: Number(times.value) })) setOpen(false);
  });
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    setOpen(false);
    button.focus();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!panel.hidden && !panel.contains(event.target) && !button.contains(event.target)) setOpen(false);
  });
  window.addEventListener('resize', () => setOpen(false));
}

/**
 * @param {object} store
 * @param {object} actions callbacks dos botões
 */
export function initHeader(store, actions) {
  const instrumentSelect = byId('instrument-select');
  const meterSelect = byId('meter-select');
  const divisionSelect = byId('division-select');
  const bpmInput = byId('bpm-input');
  const barsInput = byId('bars-input');
  const loopCheckbox = byId('loop-checkbox');
  const loopsInput = byId('loops-input');
  const exportButton = byId('export-button');
  const exportThisButton = byId('export-this-button');
  const exportMenuButton = byId('export-menu-button');
  const exportMenu = byId('export-menu');
  const exportProjectButton = byId('export-project-button');
  const importButton = byId('import-button');
  const importFile = byId('import-file');
  const toolDraw = byId('tool-draw');
  const toolSelect = byId('tool-select');
  const mergeButton = byId('merge-button');
  const splitButton = byId('split-button');
  const deleteButton = byId('delete-button');
  const clearButton = byId('clear-button');
  const clearAllButton = byId('clear-all-button');

  for (const instrument of INSTRUMENTS) {
    instrumentSelect.appendChild(createElement('option', '', { value: instrument.id, text: instrument.label }));
  }
  for (const meter of Object.keys(METERS)) {
    meterSelect.appendChild(createElement('option', '', { value: meter, text: meter }));
  }
  for (const [division, { label }] of Object.entries(DIVISIONS)) {
    divisionSelect.appendChild(createElement('option', '', { value: division, text: label }));
  }

  instrumentSelect.addEventListener('change', () => store.set({ instrument: instrumentSelect.value }));
  meterSelect.addEventListener('change', () => {
    const meter = meterSelect.value;
    const { division } = store.get();
    if (divisionFitsMeter(division, meter)) {
      store.set({ meter });
      return;
    }
    // Ex.: semínima não cabe em 3/8 (1 semínima e meia): troca para colcheia.
    store.set({ meter, division: FALLBACK_DIVISION });
    showToast(`A célula ${division} não cabe no compasso ${meter}; mudei para ${DIVISIONS[FALLBACK_DIVISION].label}.`);
  });
  divisionSelect.addEventListener('change', () => store.set({ division: divisionSelect.value }));
  loopCheckbox.addEventListener('change', () => store.set({ loop: loopCheckbox.checked }));
  bindNumberInput(bpmInput, store, 'bpm', BPM);
  bindNumberInput(barsInput, store, 'bars', BARS);
  bindNumberInput(loopsInput, store, 'loops', LOOPS);

  // Exportar: TUDO (todos os instrumentos) ou ESTE (só o selecionado), em MP3; a seta abre o menu com MP3 e WAV.
  exportButton.addEventListener('click', () => actions.onExport('mp3', 'all'));
  exportThisButton.addEventListener('click', () => actions.onExport('mp3', 'this'));
  bindMenu(exportMenuButton, exportMenu);
  bindMenu(byId('project-menu-button'), byId('project-menu'));
  bindRepeatPanel(store, actions);
  exportMenu.addEventListener('click', (event) => {
    const option = event.target.closest('[data-format]');
    if (option) actions.onExport(option.dataset.format, option.dataset.scope);
  });
  exportProjectButton.addEventListener('click', () => actions.onExportProject());
  importButton.addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', () => {
    const [file] = importFile.files;
    importFile.value = ''; // permite reimportar o mesmo arquivo
    if (file) actions.onImportProject(file);
  });
  toolDraw.addEventListener('click', () => store.set({ tool: 'draw' }));
  toolSelect.addEventListener('click', () => store.set({ tool: 'select' }));
  mergeButton.addEventListener('click', () => actions.onMerge());
  splitButton.addEventListener('click', () => actions.onSplit());
  deleteButton.addEventListener('click', () => actions.onDelete());
  clearButton.addEventListener('click', () => actions.onClear());
  clearAllButton.addEventListener('click', () => actions.onClearAll());

  const mixer = byId('mixer');
  const mixerButton = byId('mixer-button');
  const renderMixer = buildMixer(mixer, store);
  // O mixer começa fechado. Com mudo ou solo ligado, o botão avisa, para ninguém estranhar o silêncio.
  const renderMixerButton = ({ mutes, solos }) => {
    const active = [solos.length ? 'solo' : '', mutes.length ? 'mudo' : ''].filter(Boolean).join(' e ');
    mixerButton.textContent = `Volumes${active ? ` (${active})` : ''} ${mixer.hidden ? '▾' : '▴'}`;
    mixerButton.classList.toggle('btn-ready', active !== '');
    mixerButton.setAttribute('aria-expanded', String(!mixer.hidden));
  };
  mixerButton.addEventListener('click', () => {
    mixer.hidden = !mixer.hidden;
    renderMixerButton(store.get());
  });
  const labelOf = Object.fromEntries(INSTRUMENTS.map((i) => [i.id, i.label]));
  const colorOf = Object.fromEntries(INSTRUMENTS.map((i) => [i.id, i.color]));

  function render(state) {
    instrumentSelect.value = state.instrument;
    // Faixa colorida = cor das notas do instrumento atual no grid.
    instrumentSelect.style.borderLeft = `6px solid ${colorOf[state.instrument]}`;
    exportThisButton.title = `Gerar e baixar o MP3 só deste instrumento: ${labelOf[state.instrument]}`;
    for (const name of exportMenu.querySelectorAll('.export-this-name')) name.textContent = `só ${labelOf[state.instrument]}`;
    meterSelect.value = state.meter;
    for (const option of divisionSelect.options) {
      option.disabled = !divisionFitsMeter(option.value, state.meter);
    }
    divisionSelect.value = state.division;
    loopCheckbox.checked = state.loop;
    loopsInput.disabled = !state.loop;
    toolDraw.classList.toggle('is-active', state.tool !== 'select');
    toolSelect.classList.toggle('is-active', state.tool === 'select');
    toolDraw.setAttribute('aria-pressed', String(state.tool !== 'select'));
    toolSelect.setAttribute('aria-pressed', String(state.tool === 'select'));
    // Não sobrescreve um campo que o usuário está editando.
    if (document.activeElement !== bpmInput) bpmInput.value = String(state.bpm);
    if (document.activeElement !== barsInput) barsInput.value = String(state.bars);
    if (document.activeElement !== loopsInput) loopsInput.value = String(state.loops);
    renderMixer(state);
    renderMixerButton(state);
  }

  render(store.get());
  store.subscribe((state) => render(state));

  return {
    /**
     * Estado dos botões que dependem da seleção.
     * @param {{selected:number, mergeable:number, splittable:number}} counts
     */
    setSelectionState({ selected, mergeable, splittable }) {
      mergeButton.disabled = mergeable === 0;
      mergeButton.classList.toggle('btn-ready', mergeable > 0);
      mergeButton.textContent = selected > 0 ? `UNIR (${selected})` : 'UNIR';
      splitButton.disabled = splittable === 0;
      splitButton.classList.toggle('btn-ready', splittable > 0);
      splitButton.textContent = splittable > 0 ? `SEPARAR (${splittable})` : 'SEPARAR';
      deleteButton.disabled = selected === 0;
      deleteButton.classList.toggle('btn-danger-ready', selected > 0);
    },
    setExporting(busy, format = 'mp3', scope = 'all') {
      exportButton.disabled = busy;
      exportThisButton.disabled = busy;
      exportMenuButton.disabled = busy;
      const progress = `Gerando ${format.toUpperCase()}…`;
      exportButton.textContent = busy && scope === 'all' ? progress : 'EXPORTAR TUDO';
      exportThisButton.textContent = busy && scope === 'this' ? progress : 'EXPORTAR ESTE';
    },
  };
}
