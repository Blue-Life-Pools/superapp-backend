const leakTags = ['leak', 'fuga'];
export const leakMarkerOn = 'leak-marker-on';
export const leakMarkerOff = 'leak-marker-off';
export const leakReviewTags = [...leakTags, leakMarkerOn, leakMarkerOff];

type LeakNote = { tags: string[]; occurredAt: Date };

// Notes arrive in creation order so the most recent manual change wins within a month.
export function leakReviewForMonth(notes: LeakNote[], month: string) {
  const history = new Set<string>();
  let latest = { month: '', manual: false, marked: false };
  for (const note of notes) {
    const removed = note.tags.includes(leakMarkerOff);
    const manual = removed || note.tags.includes(leakMarkerOn);
    const documented = note.tags.some((tag) => leakTags.includes(tag));
    if (!manual && !documented) continue;

    const taggedMonths = note.tags.filter((tag) => /^\d{4}-(0[1-9]|1[0-2])$/.test(tag));
    const months = taggedMonths.length ? taggedMonths : [note.occurredAt.toISOString().slice(0, 7)];
    for (const date of months) {
      if (date > month) continue;
      if (documented) history.add(date);
      if (date > latest.month || (date === latest.month && (manual || !latest.manual))) {
        latest = { month: date, manual, marked: !removed };
      }
    }
  }
  return { marked: latest.marked, months: [...history].sort().reverse() };
}
