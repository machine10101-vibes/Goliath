const recordsKey = 'goliath.records.v1';
const activityLimit = 40;
const resultValues = new Set(['queued', 'complete', 'stopped', 'error']);

function readRecords() {
  try {
    const raw = JSON.parse(localStorage.getItem(recordsKey) || '');
    if (!raw || raw.version !== 1 || !Array.isArray(raw.activity)) return emptyRecords();
    const activity = [];
    for (const event of raw.activity.slice(0, activityLimit)) {
      if (!event || typeof event.title !== 'string') continue;
      const time = new Date(event.time);
      if (!event.title.trim() || Number.isNaN(time.valueOf())) continue;
      const item = { title: event.title.slice(0, 500), time };
      if (resultValues.has(event.result)) item.result = event.result;
      activity.push(item);
    }
    const completed = Number.isInteger(raw.completed) && raw.completed >= 0 ? raw.completed : 0;
    return {
      activity: activity.length ? activity : emptyRecords().activity,
      completed
    };
  } catch {
    return emptyRecords();
  }
}

function emptyRecords() {
  return { activity: [{ title: 'Dashboard ready', time: new Date() }], completed: 0 };
}

function writeRecords(activity, completed) {
  try {
    localStorage.setItem(recordsKey, JSON.stringify({
      version: 1,
      workspace: 'local-operator',
      activity: activity.slice(0, activityLimit).map((event) => ({
        title: event.title,
        result: event.result,
        time: event.time.toISOString()
      })),
      completed
    }));
  } catch {
    /* Storage can be blocked; the session still works in memory. */
  }
}
