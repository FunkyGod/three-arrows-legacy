/* Pure game logic for 《五代十国·李克用家族 / 三矢遗命》 — browser + Node tests */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LYEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STAT_KEYS = ['troops', 'supplies', 'favor', 'dread'];
  const ALL_KEYS = ['troops', 'supplies', 'favor', 'dread', 'alignment'];
  const LABELS = { troops: '兵势', supplies: '钱粮', favor: '唐望', dread: '猜忌', alignment: '史笔' };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function statValue(ctx, key) {
    if (key === 'alignment') return typeof ctx.alignment === 'number' ? ctx.alignment : 50;
    return (ctx.stats && typeof ctx.stats[key] === 'number') ? ctx.stats[key] : 0;
  }
  function hasFlag(ctx, flag) {
    if (!ctx.flags) return false;
    if (ctx.flags instanceof Set) return ctx.flags.has(flag);
    if (Array.isArray(ctx.flags)) return ctx.flags.indexOf(flag) !== -1;
    return !!ctx.flags[flag];
  }
  function matchWhen(when, ctx) {
    if (!when) return true;
    if (Array.isArray(when.any)) return when.any.some((w) => matchWhen(w, ctx));
    if (Array.isArray(when.all)) return when.all.every((w) => matchWhen(w, ctx));
    if (typeof when.not === 'object' && when.not !== null) return !matchWhen(when.not, ctx);
    if (Array.isArray(when.flagsAll) && !when.flagsAll.every((f) => hasFlag(ctx, f))) return false;
    if (Array.isArray(when.flagsNone) && when.flagsNone.some((f) => hasFlag(ctx, f))) return false;
    if (Array.isArray(when.flagsAny) && !when.flagsAny.some((f) => hasFlag(ctx, f))) return false;
    for (const k of Object.keys(when)) {
      if (['any', 'all', 'not', 'flagsAll', 'flagsNone', 'flagsAny'].includes(k)) continue;
      const m = /^(.*)(Min|Max)$/.exec(k);
      if (m) {
        const val = statValue(ctx, m[1]);
        if (m[2] === 'Min' && !(val >= when[k])) return false;
        if (m[2] === 'Max' && !(val <= when[k])) return false;
        continue;
      }
      if (ALL_KEYS.includes(k)) {
        if (statValue(ctx, k) !== when[k]) return false;
      } else if (k === 'flag') {
        if (!hasFlag(ctx, when[k])) return false;
      } else if (k === 'flagAbsent') {
        if (hasFlag(ctx, when[k])) return false;
      }
    }
    return true;
  }

  function createInitialState(meta) {
    const stats = {};
    for (const k of STAT_KEYS) stats[k] = meta.initialStats[k];
    const alignment = (meta.hiddenInitial && meta.hiddenInitial.alignment) || 50;
    return {
      nodeId: meta.startNode,
      stats,
      alignment,
      flags: [],
      history: [],
      started: true,
      endingId: null,
      earlyEnding: null,
      shuffle: {},
      pending: null,
      interlude: null,
      savedAt: Date.now(),
    };
  }

  function applyEffects(state, effects) {
    const deltas = {};
    if (!effects) return deltas;
    for (const k of ALL_KEYS) {
      if (typeof effects[k] !== 'number' || effects[k] === 0) continue;
      const before = statValue(state, k);
      const after = clamp(before + effects[k], 0, 100);
      if (k === 'alignment') state.alignment = after;
      else state.stats[k] = after;
      deltas[k] = after - before;
    }
    return deltas;
  }
  function addFlag(state, flag) {
    if (!flag) return;
    if (!Array.isArray(state.flags)) state.flags = [];
    if (state.flags.indexOf(flag) === -1) state.flags.push(flag);
  }
  function getOption(node, optionId) {
    return (node.options || []).find((o) => o.id === optionId) || null;
  }

  function applyOption(state, node, optionId, opts) {
    const option = getOption(node, optionId);
    if (!option) throw new Error('Unknown option: ' + optionId);
    const deltas = applyEffects(state, option.effects);
    for (const f of option.flags || []) addFlag(state, f);
    const record = {
      nodeId: node.id,
      nodeTitle: node.title,
      act: node.act,
      chapter: node.chapter,
      year: node.year,
      place: node.place,
      optionId: option.id,
      label: option.label,
      tone: option.tone,
      optionType: option.optionType || (option.misleading ? 'misleading' : 'wrong'),
      performance: option.performance || '',
      consequence: option.consequence || '',
      historyNote: option.historyNote || '',
      chronicle: option.chronicle || '',
      misleading: !!option.misleading,
      misleadType: option.misleadType || '',
      hint: option.hint || '',
      reveal: option.reveal || '',
      tauntType: option.tauntType || '',
      taunt: option.taunt || '',
      effects: Object.assign({}, option.effects || {}),
      deltas,
      flags: (option.flags || []).slice(),
      next: option.next,
      timedOut: !!(opts && opts.timedOut),
      alignmentAfter: state.alignment,
      statsAfter: Object.assign({}, state.stats),
    };
    state.history.push(record);
    return record;
  }

  function bodyForNode(node) { return node.body || ''; }

  function e8Info(state, meta, cpId, reason) {
    const key = cpId + ':' + reason;
    const map = (meta.rules && meta.rules.e8Reasons) || {};
    let info = map[key];
    if (!info && state && meta && meta.__e8) info = meta.__e8[key];
    let text = '';
    let label = '';
    if (info) { text = info.text || info; label = info.label || ''; }
    return { endingId: 'e8', early: { cpId, reason, label, text } };
  }

  /**
   * Evaluate a checkpoint token (@resolve:CPx).
   * Returns { endingId?, early?, nextId?, messages:[], effects:{} }
   */
  function resolveCheckpoint(state, cpId, meta, nodes) {
    const cp = ((meta.rules && meta.rules.checkpoints) || []).find((c) => c.id === cpId);
    const messages = [];
    const effects = {};
    // 1) emergency
    if (statValue(state, 'dread') >= 85 || statValue(state, 'troops') <= 0) {
      return Object.assign(e8Info(state, meta, cpId, 'emergency'), { messages, effects });
    }
    // 2) hunger
    const hunger = (meta.rules && meta.rules.hunger) || { suppliesThreshold: 10, troopsDelta: -8 };
    if (statValue(state, 'supplies') <= (hunger.suppliesThreshold == null ? 10 : hunger.suppliesThreshold)) {
      const d = applyEffects(state, { troops: hunger.troopsDelta == null ? -8 : hunger.troopsDelta });
      Object.assign(effects, d);
      messages.push('仓廪见底：军中断粮，逃卒日增。兵势 ' + (d.troops || 0));
      if (statValue(state, 'troops') <= 0) {
        return Object.assign(e8Info(state, meta, cpId, 'hunger'), { messages, effects });
      }
    }
    if (!cp) return { nextId: null, messages, effects };
    // 3) checkpoint rules
    for (const rule of cp.rules || []) {
      if (!matchWhen(rule.when, state)) continue;
      if (rule.ending) {
        return { endingId: rule.ending, early: null, reason: rule.reason || '', nextId: null, messages, effects };
      }
      if (rule.goto) {
        return Object.assign(e8Info(state, meta, cpId, rule.reason || 'emergency'), { messages, effects });
      }
      if (typeof rule.next === 'string') {
        return { nextId: rule.next, messages, effects };
      }
      if (rule.next === null) return { nextId: null, messages, effects };
    }
    return { nextId: cp.next || null, messages, effects };
  }

  function resolveEnding(state, meta) {
    const rules = (meta.rules && meta.rules.endingResolver && meta.rules.endingResolver.rules) || [];
    const sorted = rules.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
    for (const r of sorted) {
      if (matchWhen(r.when, state)) return r.ending;
    }
    return 'e1';
  }

  function keyChoices(state, endingId, meta) {
    const wanted = ((meta.rules && meta.rules.keyFlags) || {})[endingId] || [];
    const picked = [];
    for (let i = state.history.length - 1; i >= 0 && picked.length < 3; i--) {
      const h = state.history[i];
      if ((h.flags || []).some((f) => wanted.includes(f)) && !picked.some((p) => p.label === h.label)) {
        picked.unshift(h);
      }
    }
    if (picked.length < 3) {
      for (let i = state.history.length - 1; i >= 0 && picked.length < 3; i--) {
        const h = state.history[i];
        if (!picked.some((p) => p.nodeId === h.nodeId)) picked.unshift(h);
      }
    }
    return picked.map((h) => ({ nodeTitle: h.nodeTitle, label: h.label }));
  }

  function summarizeEffects(effects) {
    const out = [];
    for (const k of ALL_KEYS) {
      const v = effects && effects[k];
      if (!v) continue;
      out.push({ key: k, label: LABELS[k], value: v, sign: v > 0 ? '+' : '' });
    }
    return out;
  }

  function endingAsset(endingId, early) {
    if (endingId === 'e8') return 'end_e8';
    return 'end_' + endingId;
  }

  function simulate(meta, nodes, chooseFn) {
    const map = {};
    if (Array.isArray(nodes)) nodes.forEach((n) => { map[n.id] = n; });
    else Object.assign(map, nodes);
    const state = createInitialState(meta);
    let node = map[state.nodeId];
    const log = [];
    let guard = 0;
    while (node && node.type === 'event' && guard++ < 300) {
      const pick = chooseFn(node, state);
      let opt = null;
      if (typeof pick === 'string') opt = node.options.find((o) => o.id === pick || o.id === node.id + '_' + pick);
      else opt = node.options[Math.max(0, Math.min(node.options.length - 1, pick || 0))];
      if (!opt) opt = node.options[0];
      const rec = applyOption(state, node, opt.id, {});
      log.push({ nodeId: node.id, optionId: opt.id, optionType: opt.optionType });
      let next = opt.next;
      if (typeof next === 'string' && next.indexOf('@resolve:') === 0) {
        const cpId = next.slice('@resolve:'.length);
        const cp = resolveCheckpoint(state, cpId, meta, map);
        if (cp.endingId) return { state, endingId: cp.endingId, early: cp.early || null, log, cpId, messages: cp.messages, effects: cp.effects };
        next = cp.nextId;
        if (next === null || next === undefined) {
          const eid = resolveEnding(state, meta);
          return { state, endingId: eid, early: null, log, cpId, messages: cp.messages, effects: cp.effects };
        }
      }
      const nextNode = map[next];
      if (!nextNode) throw new Error('Missing next node ' + next + ' from ' + node.id + '/' + opt.id);
      if (nextNode.type === 'ending') return { state, endingId: nextNode.id, early: null, log };
      node = nextNode;
    }
    return { state, endingId: state.endingId || 'e1', early: null, log };
  }

  return {
    STAT_KEYS, ALL_KEYS, LABELS, clamp, statValue, hasFlag, matchWhen,
    createInitialState, applyEffects, addFlag, getOption, applyOption, bodyForNode,
    resolveCheckpoint, resolveEnding, keyChoices, summarizeEffects, endingAsset, simulate,
  };
});
