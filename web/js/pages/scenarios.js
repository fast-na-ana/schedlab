// Saved scenarios library: search, filter, sort, star, open, run, duplicate, rename, export, delete (with undo).

import { icon } from '../lib/icons.js';
import { play } from '../lib/sound.js';
import { menu, toast, confirmDialog, formDialog, segHTML, wireSegs } from '../lib/ui.js';
import { $, esc, plural, relTime, download, local, debounce } from '../lib/util.js';
import { state, loadScenarios, openScenario, deleteScenario, createScenario, patchScenario, isDirty, emit } from '../state.js';
import { ALGO, configSummary } from '../data/algorithms.js';
import { workloadHTML } from '../components/gantt.js';
import { go, saveFlow } from '../actions.js';

const EMPTY_ART = `<svg class="empty-art" viewBox="0 0 120 90" fill="none" aria-hidden="true">
  <rect x="8" y="14" width="104" height="66" rx="12" fill="var(--surface-2)" stroke="var(--border-2)"/>
  <rect x="22" y="30" width="38" height="8" rx="4" fill="var(--p0)" opacity=".85"/>
  <rect x="44" y="44" width="48" height="8" rx="4" fill="var(--accent)" opacity=".85"/>
  <rect x="30" y="58" width="26" height="8" rx="4" fill="var(--p1)" opacity=".85"/>
  <circle cx="98" cy="20" r="12" fill="var(--text)"/><path d="M98 14v12M92 20h12" stroke="var(--bg)" stroke-width="2.5" stroke-linecap="round"/>
</svg>`;

export default {
  title: 'Saved scenarios',
  crumb: 'Library',
  async mount(root, { isCurrent }) {
    let query = '';
    let filter = local.get('sl.scnFilter', 'all');
    let sort = local.get('sl.scnSort', 'updated');

    root.innerHTML = `
      <div class="toolbar">
        <div class="input-wrap search">${icon('search')}<input class="input" id="q" placeholder="Search scenarios…" autocomplete="off" aria-label="Search scenarios"></div>
        ${segHTML([{ value: 'all', label: 'All' }, { value: 'starred', label: 'Starred', icon: 'star' }], filter, { name: 'filter' })}
        <select class="select" id="sort" style="width:auto;height:36px" aria-label="Sort">
          <option value="updated">Recently updated</option>
          <option value="name">Name A–Z</option>
          <option value="size">Most processes</option>
        </select>
        <span style="flex:1"></span>
        <button class="btn btn-primary" data-act="save-current">${icon('save')} Save current workload</button>
      </div>
      <div id="grid"><div class="scn-grid">${[0, 1, 2].map(() => '<div class="card" style="height:230px;padding:16px"><div class="skel" style="height:72px"></div><div class="skel" style="height:16px;width:60%;margin-top:18px"></div><div class="skel" style="height:12px;margin-top:10px"></div></div>').join('')}</div></div>`;
    $('#sort', root).value = sort;

    let list;
    try {
      list = await loadScenarios(true);
    } catch (e) {
      $('#grid', root).innerHTML = `<div class="card empty"><h2>Couldn’t load scenarios</h2><p>${esc(e.message)}</p></div>`;
      return;
    }
    if (!isCurrent()) return;
    emit('scenarios');

    const visible = () => {
      let l = [...state.scenarios];
      const q = query.trim().toLowerCase();
      if (q) l = l.filter((s) => `${s.name} ${s.description} ${s.config.algorithm} ${ALGO[s.config.algorithm]?.name}`.toLowerCase().includes(q));
      if (filter === 'starred') l = l.filter((s) => s.starred);
      if (sort === 'name') l.sort((a, b) => a.name.localeCompare(b.name));
      else if (sort === 'size') l.sort((a, b) => b.processes.length - a.processes.length);
      else l.sort((a, b) => b.updatedAt - a.updatedAt);
      return l;
    };

    const card = (s, i) => `
      <article class="card scn-card" data-id="${s.id}" style="--i:${i}" tabindex="0" aria-label="${esc(s.name)}">
        <div class="scn-art">
          ${workloadHTML(s.processes.map((p, k) => ({ ...p, c: k })), { size: 'lg' })}
          <button class="star-btn ${s.starred ? 'on' : ''}" data-act="star" aria-label="${s.starred ? 'Unstar' : 'Star'}" data-silent>${icon('star')}</button>
        </div>
        <div class="scn-main">
          <b>${esc(s.name)}</b>
          <p>${esc(s.description || 'No description')}</p>
        </div>
        <div class="scn-foot">
          <div class="meta"><span class="badge">${esc(configSummary(s.config))}</span><span>${plural(s.processes.length, 'process', 'processes')}</span><span>·</span><span>${relTime(s.updatedAt)}</span>${state.draft.id === s.id ? '<span class="badge badge-accent">Open</span>' : ''}</div>
          <button class="btn btn-sm btn-ghost btn-icon" data-act="menu" aria-label="Scenario actions">${icon('more')}</button>
        </div>
      </article>`;

    const render = () => {
      const l = visible();
      const grid = $('#grid', root);
      if (!state.scenarios.length) {
        grid.innerHTML = `<div class="card empty">${EMPTY_ART}<h2>Your library is empty</h2><p>Save a workload to come back to it later — perfect for lab questions and viva demos.</p><div class="actions"><button class="btn btn-primary" data-act="save-current">${icon('save')} Save current workload</button><a class="btn" href="#/simulate">${icon('sliders')} Build a workload</a></div></div>`;
        return;
      }
      if (!l.length) {
        grid.innerHTML = `<div class="card empty">${icon('search', 'empty-art')}<h2>No matches</h2><p>Nothing matches “${esc(query)}”${filter === 'starred' ? ' among starred scenarios' : ''}.</p><div class="actions"><button class="btn" data-act="clear">Clear filters</button></div></div>`;
        return;
      }
      grid.innerHTML = `<div class="scn-grid">${l.map(card).join('')}</div>`;
    };
    render();

    const find = (id) => state.scenarios.find((s) => s.id === id);

    const open = (s, run = false) => {
      if (state.draft.id !== s.id || isDirty()) openScenario(s);
      play('select');
      go(run ? '/results' : '/simulate');
    };

    const remove = async (s, cardEl) => {
      if (!(await confirmDialog({ title: `Delete “${s.name}”?`, text: 'The scenario will be removed from your library.', confirm: 'Delete', danger: true }))) return;
      cardEl?.classList.add('removing');
      play('remove');
      await new Promise((r) => setTimeout(r, 260));
      try {
        await deleteScenario(s.id);
        emit('scenarios');
        render();
        toast(`“${s.name}” deleted.`, {
          type: 'info', title: 'Scenario deleted', sound: false,
          action: {
            label: 'Undo',
            fn: async () => {
              await createScenario({ name: s.name, description: s.description, processes: s.processes, config: s.config, starred: s.starred });
              emit('scenarios');
              if (isCurrent()) render();
              play('pop');
            },
          },
        });
      } catch (e) {
        cardEl?.classList.remove('removing');
        toast(e.message, { type: 'error' });
      }
    };

    const actions = (s, anchor) => {
      const cardEl = anchor.closest('.scn-card');
      menu(anchor, [
        { label: 'Open in editor', icon: 'sliders', onClick: () => open(s) },
        { label: 'Run & view results', icon: 'zap', onClick: () => open(s, true) },
        { label: 'Duplicate', icon: 'copy', onClick: async () => {
          const c = await createScenario({ name: `${s.name} (copy)`.slice(0, 60), description: s.description, processes: s.processes, config: s.config });
          emit('scenarios');
          render();
          toast(`“${c.name}” created.`, { title: 'Duplicated' });
        } },
        { label: 'Rename…', icon: 'edit', onClick: async () => {
          const r = await formDialog({ title: 'Rename scenario', fields: [
            { name: 'name', label: 'Name', value: s.name, required: true, maxlength: 60 },
            { name: 'description', label: 'Description', type: 'textarea', value: s.description, maxlength: 280 },
          ] });
          if (!r) return;
          try {
            await patchScenario(s.id, r);
            render();
            toast('Scenario updated.', { title: 'Renamed' });
          } catch (e) { toast(e.message, { type: 'error' }); }
        } },
        { label: 'Export JSON', icon: 'download', onClick: () => {
          const slug = s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'scenario';
          download(`${slug}.schedlab.json`, JSON.stringify({ name: s.name, description: s.description, processes: s.processes, config: s.config }, null, 2));
        } },
        { sep: true },
        { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(s, cardEl) },
      ], { align: 'right', width: 220 });
    };

    root.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      const cardEl = e.target.closest('.scn-card');
      const s = cardEl && find(cardEl.dataset.id);
      if (act === 'save-current') return saveFlow().then(() => isCurrent() && render());
      if (act === 'clear') {
        query = '';
        filter = 'all';
        $('#q', root).value = '';
        root.querySelector('[data-seg="filter"] [data-value="all"]').click();
        return render();
      }
      if (!s) return;
      if (act === 'star') {
        const btn = e.target.closest('.star-btn');
        const next = !s.starred;
        btn.classList.toggle('on', next);
        btn.classList.remove('pop');
        void btn.offsetWidth;
        btn.classList.add('pop');
        play(next ? 'star' : 'soft');
        try {
          await patchScenario(s.id, { starred: next });
          if (filter === 'starred') render();
        } catch (err) {
          btn.classList.toggle('on', !next);
          toast(err.message, { type: 'error' });
        }
        return;
      }
      if (act === 'menu') return actions(s, e.target.closest('[data-act]'));
      open(s);
    });
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.classList.contains('scn-card')) open(find(e.target.dataset.id));
    });
    $('#q', root).addEventListener('input', debounce((e) => {
      query = e.target.value;
      render();
    }, 120));
    $('#sort', root).addEventListener('change', (e) => {
      sort = e.target.value;
      local.set('sl.scnSort', sort);
      play('select');
      render();
    });
    wireSegs(root.querySelector('.toolbar'), (name, v) => {
      if (name === 'filter') {
        filter = v;
        local.set('sl.scnFilter', filter);
        render();
      }
    });
  },
};
