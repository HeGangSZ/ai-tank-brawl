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
