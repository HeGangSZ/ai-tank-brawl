// Array.sort is stable, so exact ties retain lineup order.
export function standings(tanks) {
  return [...tanks].sort((a, b) => b.roundWins - a.roundWins ||
    b.roundsDrawn - a.roundsDrawn || a.roundsLost - b.roundsLost);
}

const titles = [
  ["FIRST BLOOD", "第一滴血"], ["KILL", "击毁"], ["DOUBLE KILL", "双杀"],
  ["TRIPLE KILL", "三杀"], ["QUADRA KILL", "四杀"], ["PENTA KILL", "五杀"],
  ["EXTRA KILL", "超神"],
];

// The same tick-based clock drives live and recorded kills, including simultaneous hits.
export function award(kills, index, tickRate) {
  const kill = kills[index];
  let count = 1;
  let last = kill.tick;
  for (let i = index - 1; i >= 0; i--) {
    const prev = kills[i];
    if (last - prev.tick > 4 * tickRate) break;
    if (prev.shooterId !== kill.shooterId) continue;
    count++;
    last = prev.tick;
  }
  const level = index === 0 ? 0 : Math.min(count, titles.length - 1);
  const [title, subtitle] = titles[level];
  return { title, subtitle, level };
}

// Survival is patched separately and never changes the order of the rows.
export function sameStandings(prev, next) {
  if (!prev || (prev.phase === "idle") !== (next.phase === "idle") ||
      prev.tanks.length !== next.tanks.length) return false;
  return next.tanks.every((t, i) => {
    const p = prev.tanks[i];
    return p.id === t.id && p.name === t.name && p.color === t.color &&
      p.roundWins === t.roundWins && p.roundsWon === t.roundsWon &&
      p.roundsDrawn === t.roundsDrawn && p.roundsLost === t.roundsLost;
  });
}

export function sameControls(prev, next) {
  const a = prev?.settings, b = next.settings;
  if (!a || !b || prev.phase !== next.phase || prev.round !== next.round ||
      prev.fairMap !== next.fairMap || a.fairMap !== b.fairMap || a.fixedSeed !== b.fixedSeed ||
      prev.mapSeed !== next.mapSeed || a.auto !== b.auto || a.fixedMap !== b.fixedMap) return false;
  if (a.battleRoyale !== b.battleRoyale ||
      prev.rules.zone?.enabled !== next.rules.zone?.enabled) return false;
  return b.tuning.every(({ key, target, prop }) =>
    a.pendingRules[key] === b.pendingRules[key] &&
    prev.rules[target][prop] === next.rules[target][prop]);
}

// A one-shot default has no meaningful partial HP state; only show bars when
// a shell cannot remove a full-health tank in one hit.
export function showHealthBar(tank, rules) {
  const damage = Number(rules?.bullet?.damage);
  const maxHp = Number(tank?.maxHp);
  if (!Number.isFinite(maxHp) || maxHp <= 0) return false;
  // 大逃杀模式有圈外持续伤害，即使默认一击必杀也显示血量。
  if (rules?.zone?.enabled === true) return true;
  return Number.isFinite(damage) && damage > 0 && damage < maxHp;
}

// Only recorded overtime counts. Old replays have no start tick or duration.
export function replayOvertime(record, seconds, startTick) {
  const duration = record.rules.round.overtime ?? 0;
  const tick = record.roundEnd?.overtimeStartTick;
  const elapsed = tick == null ? -1 : seconds - (tick - startTick) / record.rules.tickRate;
  const active = duration > 0 && elapsed >= 0 && seconds < record.roundTime;
  return { enabled: duration > 0, active, duration, remaining: active ? Math.max(0, duration - elapsed) : 0 };
}

export function timeoutLabel(result) {
  if (result?.winnerId != null || result?.winnerName) return "超时 · 击杀最多获胜";
  return result?.overtime ? "加时到点 · 平局" : "超时 · 平局";
}
