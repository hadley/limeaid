import { recordImpressions } from "./actions";

export function impressionBatch(week: string) {
  const seen = new Set<string>();
  const pending = new Set<string>();
  let sending = false;
  return {
    add(id: string) {
      if (seen.has(id)) return;
      seen.add(id);
      pending.add(id);
    },
    async flush() {
      if (sending || !pending.size) return;
      const ids = [...pending].slice(0, 50);
      sending = true;
      try {
        await recordImpressions(week, ids);
        for (const id of ids) pending.delete(id);
      } catch {
        // Keep the batch for the next flush; tracking must not block picking.
      } finally {
        sending = false;
      }
    },
  };
}

export function observeImpressions(
  grid: HTMLElement,
  seen: (id: string) => void,
) {
  const timers = new Map<Element, ReturnType<typeof setTimeout>>();
  const cards = grid.querySelectorAll<HTMLElement>("[data-impression-id]");
  function cancel(card: Element) {
    clearTimeout(timers.get(card));
    timers.delete(card);
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, intersectionRatio, isIntersecting } of entries) {
        if (!isIntersecting || intersectionRatio < 0.5 || document.hidden) {
          cancel(target);
        } else if (!timers.has(target)) {
          timers.set(
            target,
            setTimeout(() => {
              timers.delete(target);
              const id = (target as HTMLElement).dataset.impressionId;
              if (!document.hidden && target.isConnected && id) seen(id);
            }, 1000),
          );
        }
      }
    },
    { threshold: 0.5 },
  );
  function reset() {
    observer.disconnect();
    observer.takeRecords();
    for (const card of timers.keys()) cancel(card);
    if (!document.hidden) for (const card of cards) observer.observe(card);
  }
  reset();
  document.addEventListener("visibilitychange", reset);
  return () => {
    document.removeEventListener("visibilitychange", reset);
    observer.disconnect();
    observer.takeRecords();
    for (const card of timers.keys()) cancel(card);
  };
}
