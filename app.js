const screen = document.querySelector('#screen');
const localPartners = ['Lyn', 'Edison'];
const partners = () => sync ? state.spaceMembers : localPartners;
const habits = ['Wake by 7 a.m.', 'Work out', 'Share morning schedule', 'Phone-free first 30 minutes', 'Read 30 minutes', 'Sleep at least 7 hours', 'Reflect or journal', 'Work on career goal'];
const goals = ['Our one-year plan', 'Retire by 30'];
const firstPromptWeek = '2026-12-14';
// Keep this order fixed so saved weeks always show the same prompt.
const checkinPrompts = [
  'When did you feel most connected to me this week?',
  'What’s one small thing we could do to support each other next week?',
  'What’s a moment from this week you’d like to remember?',
  'What did we handle well together this week?',
  'What would you like us to make more time for?',
  'What helped us this week?'
];
const key = 'duvie-v1';
const sync = window.duvieSync;
const nav = document.querySelector('.tab-bar');
const shell = screen.closest('.shell');
const syncMessage = document.createElement('p');
syncMessage.className = 'sync-message';
syncMessage.setAttribute('role', 'status');
syncMessage.hidden = true;
screen.before(syncMessage);
let member = null;
let sessionId;
let sessionEmail = '';
let authView = 'sign-in';
let authEmail = '';
let authBusy = false;
let onboardingMode = 'create-space';
let onboardingName = '';
let coupleCode = '';
let connection = sync ? 'loading' : 'local';
let connectionVersion = 0;
let saving = false;
let refreshing = false;
let writeVersion = 0;
const pendingRoutines = new Map();
const emptySharedState = () => ({ events: [], logs: {}, answers: {}, milestones: [[], []], spaceMembers: [], profilePhotos: {}, planStart: '2026-11-08' });
const state = emptySharedState();
if (!sync) Object.assign(state, JSON.parse(localStorage.getItem(key) || '{}'));

const localDate = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
  .map((part) => String(part).padStart(2, '0')).join('-');
const offset = (date, days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const monday = (date) => offset(date, -((date.getDay() + 6) % 7));
const week = () => localDate(monday(new Date()));
const today = () => localDate(new Date());
const longDate = (date) => new Date(date + 'T12:00:00').toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' });
const esc = (value) => String(value).replace(/[&<>"']/g, (ch) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const save = () => {
  if (!sync) localStorage.setItem(key, JSON.stringify(state));
};
const canEdit = (partner) => !sync || member?.name === partner;

function report(message, {error = false} = {}) {
  syncMessage.classList.toggle('sync-message-error', error);
  syncMessage.textContent = message;
  syncMessage.hidden = !message;
}

const reportError = (message) => report(message, {error: true});

async function storeChange(table, action, values, id, expected) {
  if (!sync) return true;
  if (connection !== 'ready' || saving) return false;
  const version = connectionVersion;
  saving = true;
  writeVersion++;
  nav.inert = true;
  screen.inert = true;
  report('Saving…');
  try {
    await sync.write(table, action, {...values, space_id: member.space_id}, id, expected);
    if (connectionVersion !== version) return false;
    report('');
    return true;
  } catch (error) {
    if (connectionVersion === version && error.code === 'stale-entry') {
      reportError('This entry changed on another device. Return to the list and reopen it to see the latest version.');
      return false;
    }
    if (connectionVersion === version) reportError('Could not confirm the save. Go to Profile → Settings → Troubleshooting to refresh, then try again.');
    return false;
  } finally {
    saving = false;
    nav.inert = false;
    screen.inert = false;
  }
}
const plannerModes = ['Month', 'Week', 'Day'];
let plannerMode = 'Week';
let calendarDay = today();
let plannerDate = calendarDay;
let routineDate = calendarDay;
let page = 'nook';
let editing = null;
let goal = 0;
let answerAuthor = null;
let profilePartner = null;
let draftPhoto = null;
const routineLog = (day, partner) => Object.hasOwn(state.logs[day] ?? {}, partner) ? state.logs[day][partner] : {};

function updateRoutine(day, partner, habit, done) {
  state.logs[day] = {...state.logs[day], [partner]: {...routineLog(day, partner), [habit]: done}};
  const plan = screen.querySelector('[data-plan-progress]');
  if (plan) plan.innerHTML = progressView({breakdown: page === 'goal'});
  const todayProgress = screen.querySelector('[data-today-progress]');
  if (todayProgress && day === today()) {
    const {done: completed, due} = routineTally(day);
    todayProgress.textContent = `Today · ${completed} of ${due} done`;
    todayProgress.nextElementSibling.value = completed;
  }
  const table = screen.querySelector('[data-routine-day]');
  if (table?.dataset.routineDay !== day) return;
  for (const checkbox of table.querySelectorAll('[data-habit]')) {
    if (checkbox.dataset.habit === habit && checkbox.dataset.partner === partner) checkbox.checked = done;
  }
  table.querySelector('#daily-commitment').textContent = dailyCommitment(day);
}

async function saveRoutine(day, partner, habit, done) {
  const previous = Boolean(routineLog(day, partner)[habit]);
  updateRoutine(day, partner, habit, done);
  if (!sync) {
    save();
    return;
  }

  const key = `${day}:${habit}`;
  if (pendingRoutines.has(key)) return;
  const version = connectionVersion;
  const {user_id: member_id, space_id} = member;
  const failureMessage = `Couldn’t save “${habits[habit]}”. Tap the checkbox to try again.`;
  if (syncMessage.textContent === failureMessage) report('');
  pendingRoutines.set(key, version);
  writeVersion++;
  let confirmed = previous;
  try {
    // Serialize writes to this checkbox while others save independently.
    while (version === connectionVersion) {
      const desired = Boolean(routineLog(day, partner)[habit]);
      if (desired === confirmed) return;
      try {
        await sync.write('routines', 'upsert', {day, member_id, space_id, habit: Number(habit), done: desired});
        confirmed = desired;
      } catch {
        if (version !== connectionVersion) return;
        updateRoutine(day, partner, habit, confirmed);
        reportError(failureMessage);
        return;
      }
    }
  } finally {
    if (pendingRoutines.get(key) === version) pendingRoutines.delete(key);
  }
}
function countRoutines(day, partner) {
  const log = routineLog(day, partner);
  return habits.reduce((count, _, index) => count + Number(Boolean(log[index])), 0);
}
const percentage = (done, due) => Math.round(done * 100 / due);
const answersFor = (weekStart) => Object.assign(Object.create(null), state.answers[weekStart]);
const hasSharedAnswers = (answers) => partners().length === 2 && partners().every((partner) => Object.hasOwn(answers, partner));

function checkinPrompt(weekStart) {
  if (weekStart < firstPromptWeek) return 'What helped us this week?';
  const index = Math.floor((Date.parse(weekStart) - Date.parse(firstPromptWeek)) / (7 * 86400000));
  return checkinPrompts[index % checkinPrompts.length];
}
const time = (value) => new Date('2000-01-01T' + value).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'});
function pageHeading(title, { parent, parentPage = parent?.toLowerCase(), subtitle } = {}) {
  return `<div class="page-heading">
    ${parent ? `<button class="back" data-go="${parentPage}"><span aria-hidden="true">←</span> ${parent}</button>` : ''}
    <h1>${title}</h1>
    ${subtitle ? `<p class="muted">${subtitle}</p>` : ''}
  </div>`;
}

function routineTally(day) {
  return {
    done: partners().reduce((total, partner) => total + countRoutines(day, partner), 0),
    due: habits.length * partners().length
  };
}

function dailyCommitment(day) {
  if (day > today()) return 'Routines open on this day.';
  const {done, due} = routineTally(day);
  return `${done} of ${due} routines · ${percentage(done, due)}%`;
}

function routineTable(day, title = 'Daily routines') {
  const future = day > today();
  return `<section class="panel" data-routine-day="${day}">
    <h2 id="routine-title">${title}</h2>
    <table class="routine-table" aria-labelledby="routine-title">
      <thead><tr><th scope="col">Routine</th>${partners().map((partner) => `<th scope="col">${esc(partner)}</th>`).join('')}</tr></thead>
      <tbody>${habits.map((habit, index) => `<tr><th scope="row">${habit}</th>
        ${partners().map((partner) => `<td><label class="routine-toggle">
          <input type="checkbox" data-habit="${index}" data-partner="${esc(partner)}" aria-label="${esc(partner)}: ${habit}"
            ${routineLog(day, partner)[index] ? 'checked' : ''} ${future || !canEdit(partner) ? 'disabled' : ''}>
        </label></td>`).join('')}</tr>`).join('')}</tbody>
    </table>
    <p class="routine-total" role="status"><strong>Together</strong> <span id="daily-commitment">${dailyCommitment(day)}</span></p>
  </section>`;
}

function dayEvents(day) {
  return state.events.filter((event) => event.date === day)
    .sort((a, b) => a.start.localeCompare(b.start));
}

function eventColor(owner) {
  const index = partners().indexOf(owner);
  return owner === 'Together' || index < 0 ? 'shared' : `partner-${index + 1}`;
}

function eventValues({date, title, start, end, owner}) {
  return {day: date, title, starts: start || null, ends: end || null, owner};
}

function plannerDays(start, length) {
  return Array.from({length}, (_, index) => offset(start, index));
}

function plannerPeriod(selected, days) {
  const monthDay = (day) => day.toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
  if (plannerMode === 'Month') return selected.toLocaleDateString(undefined, {month: 'long', year: 'numeric'});
  if (plannerMode === 'Day') return longDate(plannerDate);
  return `${monthDay(days[0])} – ${monthDay(days[6])}`;
}

function shiftPlanner(direction) {
  const selected = new Date(plannerDate + 'T12:00:00');
  if (plannerMode === 'Month') {
    const year = selected.getFullYear();
    const month = selected.getMonth() + direction;
    const lastDay = new Date(year, month + 1, 0).getDate();
    plannerDate = localDate(new Date(year, month, Math.min(selected.getDate(), lastDay)));
  } else {
    plannerDate = localDate(offset(selected, direction * (plannerMode === 'Week' ? 7 : 1)));
  }
}

function plannerCalendar(days, currentMonth) {
  if (plannerMode === 'Day') return '';
  const fullMonth = plannerMode === 'Month';
  const now = today();
  const headers = fullMonth ? days.slice(0, 7).map((day) => {
    const name = day.toLocaleDateString(undefined, {weekday: 'short'});
    return `<span class="day-name">${name}</span>`;
  }).join('') : '';
  const cells = days.map((day) => {
    const value = localDate(day);
    const events = dayEvents(value);
    const count = events.length;
    const colors = [...new Set(events.map(({owner}) => eventColor(owner)))];
    const current = value === now;
    const label = `${longDate(value)}, ${count} ${count === 1 ? 'event' : 'events'}`;
    return `<button data-date="${value}" aria-label="${label}" aria-pressed="${value === plannerDate}"
      ${current ? 'aria-current="date"' : ''} class="${day.getMonth() === currentMonth || !fullMonth ? '' : 'other-month'}">
      ${fullMonth ? '' : `<span class="day-name">${day.toLocaleDateString(undefined, {weekday: 'short'})}</span>`}
      <span class="day-number">${day.getDate()}</span>
      <span class="calendar-dots" aria-hidden="true">${colors.map((color) => `<span class="event-dot ${color}"></span>`).join('')}</span>
    </button>`;
  }).join('');
  return `<div class="week${fullMonth ? ' month' : ''}" role="group" aria-label="Select a day">${headers}${cells}</div>`;
}

function eventRows(events, {editable = false} = {}) {
  return `<ul class="event-list">${events.map((event) => `<li class="row event${editable ? '' : ' schedule-preview'}">
    ${event.start ? `<time class="muted" datetime="${esc(event.start)}">${time(event.start)}</time>` : '<span class="muted">All day</span>'}
    <span><strong>${esc(event.title)}</strong><small><span class="event-dot ${eventColor(event.owner)}" aria-hidden="true"></span>${esc(event.owner)}${editable && event.end ? ' · until ' + time(event.end) : ''}</small></span>
    ${editable ? `<button data-edit="${esc(event.id)}" aria-label="Edit ${esc(event.title)}">Edit</button>` : ''}
  </li>`).join('')}</ul>`;
}

function plannerView() {
  const selected = new Date(plannerDate + 'T12:00:00');
  const year = selected.getFullYear();
  const month = selected.getMonth();
  const weekDays = plannerDays(monday(selected), 7);
  const first = new Date(year, month, 1);
  const leadingDays = (first.getDay() + 6) % 7;
  const monthLength = new Date(year, month + 1, 0).getDate();
  const calendarDays = plannerMode === 'Month'
    ? plannerDays(monday(first), Math.ceil((leadingDays + monthLength) / 7) * 7)
    : weekDays;
  const weekly = plannerMode === 'Week';
  const agenda = (weekly ? weekDays.map(localDate) : [plannerDate])
    .map((day) => ({ day, events: dayEvents(day) })).filter(({events}) => events.length);
  return `${pageHeading('Planner')}
    <div class="planner-modes" role="group" aria-label="Calendar view">
      ${plannerModes.map((mode) => `<button data-mode="${mode}" aria-pressed="${mode === plannerMode}">${mode}</button>`).join('')}
    </div>
    <section class="content-section planner-calendar" aria-label="Calendar">
      <div class="planner-controls" role="group" aria-label="Browse calendar">
        <h2>${plannerPeriod(selected, weekDays)}</h2>
        <div class="period-actions">
          <button class="text-action" data-planner-today>Today</button>
          <button data-period="-1" aria-label="Previous ${plannerMode.toLowerCase()}">←</button>
          <button data-period="1" aria-label="Next ${plannerMode.toLowerCase()}">→</button>
        </div>
      </div>
      ${plannerCalendar(calendarDays, month)}
    </section>
    <section class="content-section">
      <div class="heading"><h2>${weekly ? 'Week’s events' : plannerMode === 'Day' ? 'Events' : longDate(plannerDate)}</h2>
        <button class="action" data-go="event" aria-label="Add event for ${longDate(plannerDate)}">+ Add event</button>
      </div>
      ${agenda.length ? agenda.map(({day, events}) => `<div class="agenda-day">
        ${weekly ? `<h3>${longDate(day)}</h3>` : ''}
        ${eventRows(events, {editable: true})}
      </div>`).join('') : `<p class="muted">Nothing scheduled for this ${weekly ? 'week' : 'day'}.</p>`}
    </section>`;
}

function routinesView() {
  return `${pageHeading('Routines', { parent: 'Goals', subtitle: longDate(routineDate) })}
    <div class="panel calendar">
      <div class="row calendar-controls" role="group" aria-label="Choose a routine date">
        <button data-routine-shift="-1" aria-label="Previous day">←</button>
        <label class="visually-hidden" for="routine-date">Routine date</label>
        <input id="routine-date" type="date" value="${routineDate}">
        <button data-routine-shift="1" aria-label="Next day">→</button>
      </div>
    </div>
    ${routineTable(routineDate)}`;
}

function eventView() {
  const event = state.events.find(({id}) => id === editing);
  const allDay = Boolean(event && !event.start);
  return `${pageHeading(event ? 'Edit event' : 'Add event', { parent: 'Planner' })}
  <div class="panel">
  <form id="event"><label>Event<input name="title" required maxlength="90" value="${esc(event?.title || '')}" placeholder="Dinner together"></label>
  <label>Date<input name="date" type="date" required value="${esc(event?.date || plannerDate)}"></label>
  <label class="all-day"><input name="allDay" type="checkbox" ${allDay ? 'checked' : ''}>All day</label>
  <fieldset class="times" ${allDay ? 'disabled hidden' : ''}>
    <label>Starts<input name="start" type="time" required value="${esc(event?.start?.slice(0, 5) || '')}"></label>
    <label><span>Ends <small>optional</small></span><input name="end" type="time" value="${esc(event?.end?.slice(0, 5) || '')}"></label>
  </fieldset>
  <label>For<select name="owner" required>
    <option value="" disabled ${event ? '' : 'selected'}>Choose who this is for</option>
    ${[...partners(), 'Together'].map((owner) => `<option ${owner === event?.owner ? 'selected' : ''}>${esc(owner)}</option>`).join('')}
  </select></label>
  <button class="primary">Save event</button><p class="error" role="alert" id="error"></p></form>
  ${event ? '<button class="danger" data-delete>Delete event</button>' : ''}
  </div>`;
}

function nookView() {
  const count = Object.values(state.answers).filter((answers) => hasSharedAnswers(answers)).length;
  const day = today();
  const events = dayEvents(day);
  const weekStart = week();
  const answers = answersFor(weekStart);
  const shared = hasSharedAnswers(answers);
  const answered = partners().filter((partner) => Object.hasOwn(answers, partner));
  const names = partners().map(esc).join(' & ');
  const checkinStatus = shared ? 'You’ve both shared this week.'
    : answered.length ? 'One answer shared. A little time for the other?'
    : 'Take a moment to reflect together.';
  return `<div class="page-heading nook-heading">
    <p class="nook-date">${longDate(day)}</p>
    <h1>Today, together</h1>
    ${names ? `<p class="muted">${names}’s shared space</p>` : ''}
  </div>
  <section class="feature-panel nook-today" aria-labelledby="nook-today-title">
    <div class="heading"><h2 id="nook-today-title">Your day</h2><button class="text-action" data-go="planner">View planner</button></div>
    ${events.length ? eventRows(events.slice(0, 2)) : `<div class="nook-empty">
      <p>No plans on the calendar yet.</p>
      <p class="muted">Make a little time for each other today.</p>
    </div>`}
    ${events.length > 2 ? `<p class="muted schedule-more">+${events.length - 2} more in your planner</p>` : ''}
    <button class="action nook-add-plan" data-go="event">Share a plan</button>
  </section>
  <section class="nook-checkin" aria-labelledby="nook-checkin-title">
    <p class="nook-eyebrow">A moment for you two</p>
    <h2 id="nook-checkin-title">${checkinPrompt(weekStart)}</h2>
    <p class="muted">${checkinStatus}</p>
    <button class="primary" data-go="checkin">${shared ? 'Read your answers' : 'Weekly check-in'}</button>
  </section>
  ${routineTable(day, 'Today’s routines')}
  <section class="nook-companion" aria-label="Your otter companion">
    <button class="pet${count ? ' learned' : ''}" data-pat aria-label="Say hi to your otter">
      <img src="nook-otter.png" alt="Otter floating with a stone" width="1774" height="887">
      Say hi
    </button>
    <div><h2>A little company</h2>
      <p class="muted" id="pet-note" aria-live="polite">${count ? 'Your otter has a stone trick to show you.' : 'Your otter is happy you’re here.'}</p>
    </div>
  </section>`;
}

function checkinPeople(answers, editableWeek) {
  const shared = hasSharedAnswers(answers);
  return partners().map((partner) => {
    const answer = Object.hasOwn(answers, partner) ? answers[partner] : '';
    const ownAnswer = canEdit(partner);
    const editingAnswer = editableWeek && ownAnswer && answerAuthor === partner;
    return `<div class="checkin-person"><div class="row">
      <strong>${esc(partner)}</strong>
      ${editableWeek && ownAnswer ? `<button data-answer-for="${esc(partner)}" aria-label="${answer ? 'Edit' : 'Write'} ${esc(partner)}’s answer">${answer ? 'Edit answer' : 'Write answer'}</button>` : ''}
    </div>
    ${editingAnswer ? `<form id="checkin" data-author="${esc(partner)}" data-week="${editableWeek}">
      <label>${esc(partner)}’s answer<textarea name="answer" required rows="5" maxlength="1500">${esc(answer)}</textarea></label>
      <button class="primary">${answer ? 'Update answer' : 'Share answer'}</button>
      <p class="error" role="alert" id="error"></p>
    </form>` : answer && (shared || ownAnswer) ? `<p class="checkin-answer">${esc(answer)}</p>`
      : `<p class="muted">${answer ? 'Answer shared' : 'No answer shared'}</p>`}</div>`;
  }).join('');
}

function checkinView() {
  const weekStart = week();
  const answers = answersFor(weekStart);
  return `${pageHeading('Weekly check-in', { parent: 'Nook' })}
    <section class="panel"><h2>${checkinPrompt(weekStart)}</h2>
    <p class="muted">${hasSharedAnswers(answers) ? 'You’ve both answered.' : 'You can read each other’s answers once you’ve both shared.'}</p>
    ${checkinPeople(answers, weekStart)}</section>
    <button class="text-action" data-go="checkin-history">View past check-ins</button>`;
}

function checkinHistoryView() {
  const currentWeek = week();
  const pastWeeks = Object.keys(state.answers)
    .filter((date) => date < currentWeek && partners().some((partner) => Object.hasOwn(state.answers[date], partner)))
    .sort().reverse();
  return `${pageHeading('Past check-ins', { parent: 'Weekly check-in', parentPage: 'checkin' })}
    ${pastWeeks.length ? pastWeeks.map((date) => `<section class="panel">
      <h2>Week of ${planDate(date)}</h2>
      <p class="muted">${checkinPrompt(date)}</p>
      ${checkinPeople(state.answers[date])}
    </section>`).join('') : '<p class="muted">No past check-ins yet.</p>'}`;
}

function planEnd() {
  const day = new Date(state.planStart + 'T12:00:00');
  const year = day.getFullYear() + 1;
  const month = day.getMonth();
  const lastDay = new Date(year, month + 1, 0).getDate();
  return localDate(new Date(year, month, Math.min(day.getDate(), lastDay)));
}

function planDate(value) {
  return new Date(value + 'T12:00:00').toLocaleDateString(undefined, {month:'short', day:'numeric', year:'numeric'});
}

function progressView({breakdown = false} = {}) {
  const first = state.planStart;
  const last = planEnd();
  const end = [today(), localDate(offset(new Date(last + 'T12:00:00'), 1))].sort()[0];
  const days = Math.max(0, (Date.parse(end) - Date.parse(first)) / 86400000);
  if (!days) return '<p class="muted">Progress starts after the first day of the plan.</p>';

  const scoredDays = Object.keys(state.logs).filter((day) => day >= first && day < end);
  const people = partners();
  if (!people.length) return '';
  const due = days * habits.length;
  const counts = people.map((partner) => habits.map((_, index) =>
    scoredDays.reduce((total, day) => total + Number(Boolean(routineLog(day, partner)[index])), 0)));
  const scores = counts.map((person) => person.reduce((total, count) => total + count, 0));
  const combined = scores.reduce((total, score) => total + score, 0);
  const combinedDue = due * people.length;
  return `<dl class="commitment-scores">
    ${people.map((partner, index) => `<div><dt>${esc(partner)}</dt><dd>${percentage(scores[index], due)}%</dd></div>`).join('')}
    <div><dt>Together</dt><dd>${percentage(combined, combinedDue)}%</dd></div>
  </dl>
  ${breakdown ? `<div class="plan-target">
    <div class="plan-target-track">
      <progress class="routine-progress" value="${combined}" max="${combinedDue}" aria-label="Combined routine progress"></progress>
    </div>
    <p class="muted">${combined} of ${combinedDue} completed · Target over 90%</p>
  </div>
  <table class="routine-table habit-breakdown">
    <caption>Completion by routine</caption>
    <thead><tr><th scope="col">Routine</th>${people.map((person) => `<th scope="col">${esc(person)}</th>`).join('')}<th scope="col">Together</th></tr></thead>
    <tbody>${habits.map((habit, index) => {
      const total = counts.reduce((sum, person) => sum + person[index], 0);
      return `<tr><th scope="row">${habit}</th>
        ${counts.map((person) => `<td>${percentage(person[index], days)}%</td>`).join('')}
        <td>${percentage(total, days * people.length)}%</td></tr>`;
    }).join('')}</tbody>
  </table>` : ''}`;
}

function milestoneRow(item) {
  return `<div class="row milestone">
    <span>${esc(item.title)} ${item.done ? `<small>· ${longDate(item.done)}</small>` : ''}</span>
    <div class="milestone-actions">
      <button data-milestone-edit="${esc(item.id)}" aria-label="Edit ${esc(item.title)}">Edit</button>
      <button data-complete="${esc(item.id)}">${item.done ? 'Undo' : 'Mark complete'}</button>
    </div>
  </div>`;
}

function goalView() {
  const milestones = state.milestones[goal];
  const completed = milestones.filter((item) => item.done);
  const completeCount = completed.length;
  const plant = `<span class="plant" role="img" aria-label="${completeCount} milestones complete">${completeCount ? '✿' : '♧'}</span>`;
  return `${pageHeading(goals[goal] + ' ' + plant, {
    parent: 'Goals',
    subtitle: goal === 0 ? `Through ${planDate(planEnd())} · Target over 90%` : ''
  })}
  ${goal === 0 ? `<section class="panel"><h2>Habit progress</h2><p class="muted">All routines due from ${planDate(state.planStart)} through yesterday, up to the end of the plan.</p><div data-plan-progress>${progressView({breakdown: true})}</div></section>` : ''}
  <section class="panel"><h2>Next milestones</h2>
    ${milestones.filter((item) => !item.done).map(milestoneRow).join('')}
    <form id="milestone">
      <label>Add a milestone<input name="title" required maxlength="140" placeholder="${goal === 1 ? 'Define retirement together' : 'Choose a shared next step'}"></label>
      <button class="primary">Add milestone</button><p class="error" role="alert" id="error"></p>
    </form>
  </section>
  <section class="panel"><h2>Milestone history</h2>
    ${completeCount ? completed.map(milestoneRow).join('') : '<p class="muted">Completed milestones will appear here.</p>'}
  </section>`;
}

function editMilestoneView() {
  const item = state.milestones[goal].find(({id}) => id === editing);
  return `${pageHeading('Edit milestone', {parent: goals[goal], parentPage: 'goal'})}
    ${item ? `<form class="panel" id="edit-milestone">
      <label>Milestone<input name="title" required maxlength="140" value="${esc(item.title)}"></label>
      <button class="primary">Save milestone</button><p class="error" role="alert" id="error"></p>
    </form>` : '<p class="muted">This milestone is no longer available.</p>'}`;
}

function goalsView() {
  const {done, due} = routineTally(today());
  return `${pageHeading('Goals')}
    <section class="content-section">
      <div class="heading"><h2>Daily routines</h2>
        <button class="action" data-go="routines">Log routines</button>
      </div>
      <p class="muted" data-today-progress>Today · ${done} of ${due} done</p>
      <progress class="routine-progress" value="${done}" max="${due}" aria-label="Today’s routine progress"></progress>
    </section>
    <section class="content-section">
      <div class="heading"><h2>Our one-year plan</h2><button class="text-action" data-goal="0">Open plan</button></div>
      <p class="muted">Target over 90% · Through yesterday</p>
      <div data-plan-progress>${progressView()}</div>
    </section>
    <section class="content-section">
      <div class="heading"><h2>Retire by 30</h2><button class="text-action" data-goal="1">Open goal</button></div>
      <p class="muted">${esc(state.milestones[1].find((item) => !item.done)?.title || 'Choose your next milestone together.')}</p>
    </section>`;
}

const photoFormat = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

function profileAvatar(name, photo = state.profilePhotos[name]) {
  const image = photo && photoFormat.test(photo);
  return `<div class="profile-avatar" aria-hidden="true">
    ${image ? `<img src="${esc(photo)}" alt="">` : esc(name.charAt(0))}
  </div>`;
}

function profileView() {
  const people = partners();
  return `<div class="heading profile-heading">
    ${pageHeading('Profile')}
    <button class="profile-settings" data-go="settings" aria-label="Settings">
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
        <path d="M10 3h4l.6 2.4 2 .9 2.2-1.2 2.1 3.5-1.8 1.8v2.4l1.8 1.8-2.1 3.5-2.2-1.1-2 .9L14 21h-4l-.6-2.4-2-.9-2.2 1.1L3 15.3l1.8-1.8v-2.4L3 9.3l2.2-3.5 2.2 1.2 2-.9Z"/>
        <circle cx="12" cy="12" r="3"/>
      </svg>
    </button>
  </div>
  <section class="feature-panel couple-profile" aria-label="Couple profile">
    <div class="couple-portraits">
      ${people.map((name) => `<div class="couple-person">
        ${profileAvatar(name)}
        <h2>${esc(name)}</h2>
        ${member?.name === name ? '<p class="muted">You</p>' : ''}
      </div>`).join('<span class="couple-heart" aria-hidden="true">♡</span>')}
    </div>
    <div class="profile-actions">
      ${people.filter(canEdit).map((name) => `<button class="action" data-profile-for="${esc(name)}">${sync ? 'Edit your profile' : 'Edit ' + esc(name) + '’s photo'}</button>`).join('')}
    </div>
  </section>
  ${sync ? `<div class="content-section">
    <button class="profile-link couple-connection" data-go="couple">
      <span><strong>Couple connection</strong><small>${people.length === 2 ? 'Connected' : 'Waiting for your partner'}</small></span>
      <span class="profile-chevron" aria-hidden="true">›</span>
    </button>
  </div>` : '<p class="muted profile-local">Profiles are saved in this browser.</p>'}`;
}

function settingsView() {
  return `${pageHeading('Settings', {parent: 'Profile'})}
    <section class="panel">
      <h2>Nook</h2>
      <label class="row setting-toggle"><span>Animate the otter</span>
        <input type="checkbox" id="otter-animation" ${animationsEnabled() ? 'checked' : ''}>
      </label>
    </section>
    ${sync ? `<section class="panel settings-account">
      <h2>Account</h2>
      <p class="muted">Signed in as ${esc(member.name)}</p>
      <button class="profile-link" data-go="couple">
        <span>Couple connection</span><span class="profile-chevron" aria-hidden="true">›</span>
      </button>
      <button class="profile-link" data-go="troubleshooting">
        <span>Troubleshooting</span><span class="profile-chevron" aria-hidden="true">›</span>
      </button>
      <button class="profile-link" data-go="password">
        <span>Set or change password</span><span class="profile-chevron" aria-hidden="true">›</span>
      </button>
      <button class="profile-link" data-sign-out>Sign out</button>
    </section>` : ''}`;
}

function coupleView() {
  const partner = state.spaceMembers.find((name) => name !== member.name);
  return `${pageHeading('Couple connection', {parent: 'Profile'})}
    <section class="panel couple-details">
      <div class="couple-intro">
        <h2>${partner ? 'Connected' : 'Waiting for your partner'}</h2>
        <p class="muted">${partner ? `You and ${esc(partner)} share this Duvie space.` : (sync.signupEnabled ? 'Ask your partner to create an account and enter a couple code.' : 'Your partner’s account can be linked to this Duvie space.')}</p>
      </div>
      ${partner || !sync.signupEnabled ? '' : coupleCode ? `
        <div class="couple-code">
          <label for="couple-code-value">Couple code</label>
          <input id="couple-code-value" readonly value="${esc(coupleCode)}" aria-describedby="couple-code-help">
          <p class="muted" id="couple-code-help">Share privately with your partner. The code can be used once and expires in 24 hours.</p>
        </div>
        <div class="couple-actions">
          <button class="primary" data-copy-couple-code>Copy code</button>
          <button class="text-action" data-couple-code>Generate a new code</button>
        </div>
      ` : '<button class="primary" data-couple-code>Get a couple code</button>'}
    </section>`;
}

function troubleshootingView() {
  return `${pageHeading('Troubleshooting', {parent: 'Settings'})}
    <section class="panel">
      <p>Use this if a photo, routine, or event is missing.</p>
      <button class="profile-link" data-refresh>Refresh shared data</button>
    </section>`;
}

function editProfileView() {
  const photo = state.profilePhotos[profilePartner];
  return `${pageHeading('Edit profile', {parent: 'Profile'})}
    <section class="panel edit-profile">
      ${profileAvatar(profilePartner)}
      <h2>${esc(profilePartner)}</h2>
      <form id="profile-photo">
        <label class="action photo-picker">Choose photo
          <input type="file" name="photo" accept="image/*" aria-describedby="photo-help">
        </label>
        <p class="muted" id="photo-help">${sync ? 'Your partner can see this photo.' : 'This photo stays in this browser.'}</p>
        <p class="error" id="photo-error" role="alert"></p>
        <div class="profile-actions">
          <button class="primary" name="action" value="save" disabled>Save photo</button>
          ${photo ? '<button name="action" value="remove">Remove photo</button>' : ''}
        </div>
      </form>
    </section>`;
}

async function makeProfilePhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const size = Math.min(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fbf7ef';
    context.fillRect(0, 0, 256, 256);
    context.drawImage(image, (image.naturalWidth - size) / 2, (image.naturalHeight - size) / 2, size, size, 0, 0, 256, 256);
    const photo = canvas.toDataURL('image/jpeg', 0.82);
    if (!photoFormat.test(photo) || photo.length > 131072) throw new Error('Photo could not be prepared.');
    return photo;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const views = {
  'edit-milestone': editMilestoneView,
  nook: nookView, planner: plannerView, event: eventView, checkin: checkinView,
  'checkin-history': checkinHistoryView,
  routines: routinesView, goals: goalsView, goal: goalView, profile: profileView,
  settings: settingsView, couple: coupleView, troubleshooting: troubleshootingView, 'edit-profile': editProfileView, password: () => passwordView(false)
};

function authLayout(title, content, options) {
  return `<div class="auth-flow">
    ${pageHeading(title, options)}
    <div data-auth-status></div>
    ${content}
  </div>`;
}

function passwordView(fromLink) {
  return authLayout(fromLink ? 'Set your password' : 'Set or change password', `
    <form id="set-password" method="post">
      <label>Email address<input type="email" name="email" autocomplete="username" value="${esc(sessionEmail)}" readonly></label>
      <label>New password<input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="32" aria-describedby="password-help" required></label>
      <label>Confirm password<input type="password" name="confirmation" autocomplete="new-password" minlength="12" maxlength="32" required></label>
      <p class="muted auth-hint" id="password-help">Use 12–32 characters.</p>
      <button class="primary">Save password</button>
    </form>
    ${fromLink ? '<button class="auth-option" data-skip-password>Skip for now</button>' : ''}
  `, fromLink ? undefined : {parent: 'Settings'});
}

function onboardingView() {
  const joining = onboardingMode === 'join-space';
  return authLayout(joining ? 'Join your partner' : 'Set up your space', `
    <form id="space-setup" method="post">
      <label>Your name<input name="displayName" autocomplete="given-name" maxlength="30" value="${esc(onboardingName)}" required></label>
      ${joining ? '<label>Couple code<input name="coupleCode" autocapitalize="none" spellcheck="false" required></label>' : ''}
      <button class="primary">${joining ? 'Join space' : 'Create a space'}</button>
    </form>
    <div class="auth-options couple-options">
      <button data-onboarding-mode="${joining ? 'create-space' : 'join-space'}">${joining ? 'Create my own space' : 'I have a couple code'}</button>
      <button data-sign-out>Sign out</button>
    </div>
  `);
}

const backToSignIn = '<button class="auth-option" data-auth-view="sign-in"><span aria-hidden="true">←</span> Back to sign in</button>';

function connectionView() {
  if (connection === 'loading') return authLayout('Connecting to Duvie…', '');
  if (connection === 'error') return authLayout('Connection unavailable', '<p>Refresh to try again.</p>');
  if (connection === 'unlinked') {
    return sync.signupEnabled ? onboardingView() : authLayout('Pairing pending', `
      <p>This account is waiting to be linked to a Duvie space.</p>
      <button class="auth-option" data-sign-out>Sign out</button>
    `);
  }
  if (connection === 'password-setup') return passwordView(true);
  if (authView === 'confirm-email' || authView === 'reset-email') {
    const resetting = authView === 'reset-email';
    return authLayout('Check your email', `
      <p>${resetting
        ? 'Follow the link in the email to reset your password.'
        : `Follow the link we sent to <strong>${esc(authEmail)}</strong> to confirm your email address.`}</p>
      ${resetting ? `<div class="auth-options">
        <button data-auth-view="password-link">Change email address</button>
        ${backToSignIn}
      </div>` : backToSignIn}
    `);
  }

  const passwordSignIn = authView === 'sign-in';
  const creating = authView === 'create-account';
  const title = passwordSignIn ? 'Sign in' : creating ? 'Create account' : 'Reset password';
  const submit = passwordSignIn || creating ? title : 'Send reset link';
  return authLayout(title, `
    <form id="${authView}" method="post">
      <label>Email address<input type="email" name="email" autocomplete="username" autocapitalize="none" value="${esc(authEmail)}" required></label>
      ${passwordSignIn ? '<label>Password<input type="password" name="password" autocomplete="current-password" required></label>' : ''}
      ${creating ? '<label>Password<input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="32" aria-describedby="password-help" required></label><p class="muted auth-hint" id="password-help">Use 12–32 characters.</p>' : ''}
      <button class="primary">${submit}</button>
    </form>
    ${passwordSignIn ? `<div class="auth-options">
      <button data-auth-view="password-link">Reset password</button>
      ${sync.signupEnabled ? '<button data-auth-view="create-account">Create account</button>' : ''}
    </div>` : backToSignIn}
  `);
}

function render() {
  nav.hidden = Boolean(sync && connection !== 'ready');
  shell.classList.toggle('auth-shell', nav.hidden);
  if (screen.contains(syncMessage)) screen.before(syncMessage);
  screen.innerHTML = nav.hidden ? connectionView() : views[page]();
  screen.querySelector('[data-auth-status]')?.replaceWith(syncMessage);
  const parent = {event: 'planner', checkin: 'nook', 'checkin-history': 'nook', routines: 'goals', goal: 'goals', 'edit-milestone': 'goals',
    settings: 'profile', couple: 'profile', troubleshooting: 'profile', 'edit-profile': 'profile', password: 'profile'}[page] || page;
  document.querySelectorAll('nav button').forEach((button) => {
    if (button.dataset.page === parent) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
}

function animationKey() {
  return 'duvie-animation-' + member.user_id;
}

function animationsEnabled() {
  return sync ? localStorage.getItem(animationKey()) !== 'false' : state.otterAnimations !== false;
}

async function showSession(session, {setupPassword = false, continueSetup = false} = {}) {
  const nextId = session?.user?.id || null;
  if (nextId === sessionId && !setupPassword && !continueSetup) return;
  sessionId = nextId;
  sessionEmail = session?.user?.email ?? '';
  onboardingMode = 'create-space';
  onboardingName = '';
  coupleCode = '';
  const version = ++connectionVersion;
  pendingRoutines.clear();
  member = null;
  profilePartner = null;
  draftPhoto = null;
  Object.assign(state, emptySharedState());
  connection = session ? (setupPassword ? 'password-setup' : 'loading') : 'sign-in';
  authView = 'sign-in';
  authEmail = '';
  page = 'nook';
  editing = null;
  answerAuthor = null;
  render();
  report('');
  if (!session || setupPassword) return;

  try {
    const identity = await sync.member(nextId);
    const shared = identity && await sync.load(identity.space_id);
    if (version !== connectionVersion) return;
    if (identity) {
      member = identity;
      Object.assign(state, shared);
    }
    connection = identity ? 'ready' : 'unlinked';
  } catch {
    if (version !== connectionVersion) return;
    connection = 'error';
  }
  render();
}

async function finishPasswordSetup() {
  try {
    await showSession(await sync.getSession(), {continueSetup: true});
  } catch {
    reportError('Could not finish signing in. Reload Duvie to try again.');
  }
}

async function submitAuth(form, data, submit) {
  if (authBusy) return;
  const id = form.id;
  const email = data.email.trim();
  const password = data.password;
  if (id === 'set-password' || id === 'create-account') {
    if (id === 'set-password' && password !== data.confirmation) return reportError('The passwords don’t match.');
    if (password.length < 12 || password.length > 32) {
      return reportError('Use 12–32 characters.');
    }
    if (new TextEncoder().encode(password).length > 72) {
      return reportError('Use fewer symbols or emoji in your password.');
    }
  }

  authBusy = true;
  screen.inert = true;
  nav.inert = true;
  const version = connectionVersion;
  const wasSetup = connection === 'password-setup';
  try {
    if (id === 'sign-in') {
      report('Signing in…');
      const session = await sync.signIn(email, password);
      await showSession(session);
    } else if (id === 'create-account') {
      report('Creating your account…');
      const result = await sync.signUp(email, password);
      if (version !== connectionVersion) return;
      if (result.session) await showSession(result.session);
      else {
        authEmail = email;
        authView = result.user?.identities?.length === 0 ? 'sign-in' : 'confirm-email';
        render();
        report(authView === 'sign-in' ? 'Sign in or reset your password.' : '');
      }
    } else if (id === 'set-password') {
      report('Saving password…');
      await sync.updatePassword(password);
      form.reset();
      if (version !== connectionVersion) return;
      if (wasSetup) await finishPasswordSetup();
      else {
        page = 'settings';
        render();
      }
      if (connection === 'ready') report('Password saved.');
    } else {
      report('Sending email…');
      await sync.sendPasswordLink(email);
      if (version === connectionVersion) {
        authEmail = email;
        authView = 'reset-email';
        report('');
        render();
        const heading = screen.querySelector('h1');
        heading.tabIndex = -1;
        screen.inert = false;
        heading.focus();
      }
    }
  } catch (error) {
    if (version !== connectionVersion) return;
    const code = error?.code;
    if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') {
      reportError('Too many attempts. Please try again later.');
    } else if (code === 'email_address_not_authorized') {
      reportError('Duvie couldn’t send an email to this address. Please try again later.');
    } else if (id === 'sign-in') {
      reportError(code === 'invalid_credentials' || code === 'email_not_confirmed'
        ? 'Email or password didn’t match.'
        : 'Couldn’t connect to sign in. Try again in a moment.');
    } else if (id === 'create-account') {
      if (code === 'user_already_exists' || code === 'email_exists') {
        authEmail = email;
        authView = 'sign-in';
        render();
        report('Sign in or reset your password.');
      } else if (code === 'weak_password') {
        reportError('Choose a stronger password.');
      } else {
        reportError('Couldn’t create your account. Check your email and try again.');
      }
    } else if (id === 'set-password') {
      if (code === 'reauthentication_needed' || code === 'session_not_found') {
        reportError('Duvie needs a fresh sign-in. Sign out, then reset your password.');
      } else if (code === 'weak_password' || code === 'same_password') {
        reportError('Choose a stronger password you haven’t used for Duvie before.');
      } else {
        reportError('Couldn’t save your password. Try again in a moment.');
      }
    } else {
      reportError('Couldn’t send the email. Check your address and try again.');
    }
  } finally {
    authBusy = false;
    screen.inert = false;
    nav.inert = false;
    if (screen.contains(form)) submit.focus({preventScroll: true});
  }
}

async function submitSpace(form) {
  if (connection !== 'unlinked' || authBusy) return;
  const data = new FormData(form);
  const name = data.get('displayName').trim();
  const code = data.get('coupleCode')?.replace(/[\s-]/g, '').toLowerCase() ?? null;
  if (!name || name.toLowerCase() === 'together') return reportError('Choose a name to display in Duvie.');
  if (code !== null && !/^[a-f0-9]{32}$/.test(code)) return reportError('Enter the full couple code from your partner.');
  authBusy = true;
  screen.inert = true;
  const version = connectionVersion;
  try {
    report(code ? 'Joining your partner…' : 'Creating your space…');
    const session = await sync.getSession();
    if (!session || version !== connectionVersion) return;
    await sync.onboard(name, code);
    if (version === connectionVersion) await showSession(session, {continueSetup: true});
  } catch (error) {
    if (version !== connectionVersion) return;
    if (error?.code === 'P0001') reportError(error.message);
    else reportError('Couldn’t set up your space. Try again.');
  } finally {
    authBusy = false;
    screen.inert = false;
  }
}

function hasOpenDraft() {
  return Boolean(screen.querySelector('form:not(#milestone), #milestone input:focus')
    || screen.querySelector('#milestone input')?.value);
}

function refreshCalendarDay() {
  const day = today();
  if (day === calendarDay || saving || hasOpenDraft()) return;

  if (plannerDate === calendarDay) plannerDate = day;
  if (routineDate === calendarDay) routineDate = day;
  calendarDay = day;

  if (['local', 'ready'].includes(connection)
    && ['nook', 'planner', 'routines', 'goals', 'goal', 'checkin', 'checkin-history'].includes(page)) {
    render();
  }
}

async function refreshShared(manual = false) {
  if (connection !== 'ready' || saving || refreshing || pendingRoutines.size || hasOpenDraft()) return;
  const version = connectionVersion;
  const initialWrite = writeVersion;
  refreshing = true;
  if (manual) report('Refreshing…');
  try {
    const shared = await sync.load(member.space_id);
    if (version !== connectionVersion || initialWrite !== writeVersion || hasOpenDraft()) return;

    const changed = Object.entries(shared).some(([key, value]) =>
      JSON.stringify(state[key]) !== JSON.stringify(value));
    if (changed) {
      Object.assign(state, shared);
      render();
    }
    if (manual) {
      report('Shared data refreshed.');
      screen.querySelector('[data-refresh]')?.focus({preventScroll: true});
    }
  } catch {
    if (manual && version === connectionVersion) reportError('Could not refresh. Try again in Profile → Settings → Troubleshooting.');
  } finally {
    if (manual && version === connectionVersion && syncMessage.textContent === 'Refreshing…') report('');
    refreshing = false;
  }
}

document.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button || saving || authBusy) return;
  if (button.hasAttribute('data-skip-password')) {
    await finishPasswordSetup();
    return;
  }
  if (button.dataset.authView && connection === 'sign-in') {
    authEmail = screen.querySelector('input[name="email"]')?.value ?? authEmail;
    authView = button.dataset.authView;
    report('');
    render();
    screen.querySelector('input[name="email"]')?.focus();
    return;
  }
  if (button.dataset.onboardingMode && connection === 'unlinked') {
    onboardingName = screen.querySelector('input[name="displayName"]').value;
    onboardingMode = button.dataset.onboardingMode;
    report('');
    render();
    return;
  }
  if (button.hasAttribute('data-sign-out')) {
    button.disabled = true;
    try {
      await sync.signOut();
      await showSession(null);
    } catch {
      button.disabled = false;
      reportError('Could not sign out. Try again.');
    }
    return;
  }
  if (button.hasAttribute('data-refresh')) {
    await refreshShared(true);
    return;
  }
  if (sync && connection !== 'ready') return;
  if (button.hasAttribute('data-copy-couple-code')) {
    const input = screen.querySelector('.couple-code input');
    try {
      await navigator.clipboard.writeText(input.value);
      report('Couple code copied.');
    } catch {
      input.focus();
      input.select();
      report('Copy the selected code to share it.');
    }
    return;
  }
  if (button.hasAttribute('data-couple-code')) {
    const version = connectionVersion;
    button.disabled = true;
    try {
      const code = await sync.createCoupleCode();
      if (version !== connectionVersion) return;
      coupleCode = code;
      if (page === 'couple') render();
    } catch {
      if (version === connectionVersion) reportError('Couldn’t create a code. Refresh shared data and try again.');
    } finally {
      button.disabled = false;
    }
    return;
  }
  const {page:tab, go, date:day, mode, period, routineShift, edit, goal:target, complete, milestoneEdit} = button.dataset;
  if (button.hasAttribute('data-pat')) {
    if (animationsEnabled()) {
      button.classList.remove('pat');
      void button.offsetWidth;
      button.classList.add('pat');
    }
    document.querySelector('#pet-note').textContent = Object.values(state.answers).some((a) => hasSharedAnswers(a))
      ? 'Your otter balances the stone and catches it.' : 'Your otter gives a little wiggle.';
    return;
  }
  const previousPage = page;
  const hadDraft = hasOpenDraft();
  if (button.dataset.profileFor) {
    const name = button.dataset.profileFor;
    if (!partners().includes(name) || !canEdit(name)) return;
    profilePartner = name;
    draftPhoto = null;
    page = 'edit-profile';
  } else if (tab || go) {
    if (page === 'nook' && go === 'planner') {
      plannerDate = today();
      plannerMode = 'Day';
    }
    if (page === 'nook' && go === 'event') plannerDate = today();
    if (page === 'goals' && go === 'routines') routineDate = today();
    page = tab || go;
    if (previousPage === 'edit-profile') {
      profilePartner = null;
      draftPhoto = null;
    }
    editing = null;
    answerAuthor = null;
  }
  else if (button.dataset.answerFor) answerAuthor = button.dataset.answerFor;
  else if (day) plannerDate = day;
  else if (mode) plannerMode = mode;
  else if (period) shiftPlanner(Number(period));
  else if (button.hasAttribute('data-planner-today')) plannerDate = today();
  else if (routineShift) routineDate = localDate(offset(new Date(routineDate + 'T12:00:00'), Number(routineShift)));
  else if (edit) {
    const item = state.events.find(({id}) => id === edit);
    if (!item) return;
    editing = edit;
    plannerDate = item.date;
    page = 'event';
  }
  else if (target !== undefined) { goal = Number(target); page = 'goal'; }
  else if (milestoneEdit !== undefined) {
    editing = milestoneEdit;
    page = 'edit-milestone';
  }
  else if (complete !== undefined) {
    const item = state.milestones[goal].find(({id}) => id === complete);
    if (!item) return;
    const done = item.done ? null : today();
    if (!await storeChange('milestones', 'update', {done}, item.id, {done: item.done})) return;
    item.done = done;
    save();
  } else if (button.hasAttribute('data-delete')) {
    if (!confirm('Delete this event?')) return;
    const item = state.events.find(({id}) => id === editing);
    if (!item || !await storeChange('events', 'delete', {}, editing, eventValues(item))) return;
    state.events = state.events.filter(({id}) => id !== editing);
    editing = null;
    page = 'planner';
    save();
  } else return;
  render();
  if (page !== previousPage) {
    window.scrollTo(0, 0);
    if (page === 'edit-milestone') screen.querySelector('#edit-milestone input')?.focus({preventScroll: true});
    if (sync && hadDraft) void refreshShared();
  }
  else if (day) screen.querySelector(`[data-date="${day}"]`)?.focus({preventScroll: true});
  else if (mode) screen.querySelector(`[data-mode="${mode}"]`)?.focus({preventScroll: true});
  else if (period) screen.querySelector(`[data-period="${period}"]`)?.focus({preventScroll: true});
  else if (routineShift) screen.querySelector(`[data-routine-shift="${routineShift}"]`)?.focus({preventScroll: true});
  else if (button.hasAttribute('data-planner-today')) screen.querySelector('[data-planner-today]')?.focus({preventScroll: true});
});

screen.addEventListener('change', async ({target}) => {
  if (target.form?.id === 'event' && target.name === 'allDay') {
    const times = target.form.querySelector('.times');
    times.hidden = target.checked;
    times.disabled = target.checked;
    return;
  }
  if (target.form?.id === 'profile-photo') {
    if (target.name !== 'photo') return;
    const file = target.files[0];
    if (!file) return;
    const form = target.form;
    const saveButton = form.querySelector('[value="save"]');
    const error = form.querySelector('#photo-error');
    draftPhoto = null;
    saveButton.disabled = true;
    error.textContent = '';
    try {
      const photo = await makeProfilePhoto(file);
      if (!screen.contains(form) || target.files[0] !== file) return;
      draftPhoto = photo;
      form.parentElement.querySelector('.profile-avatar').outerHTML = profileAvatar(profilePartner, photo);
      saveButton.disabled = false;
    } catch {
      if (!screen.contains(form) || target.files[0] !== file) return;
      target.value = '';
      form.parentElement.querySelector('.profile-avatar').outerHTML = profileAvatar(profilePartner);
      error.textContent = 'Could not open that image. Try a JPEG or PNG.';
    }
    return;
  }
  if (target.id === 'routine-date') {
    if (target.value && target.validity.valid) routineDate = target.value;
    render();
    screen.querySelector('#routine-date').focus();
    return;
  }
  if (target.id === 'otter-animation') {
    if (sync) localStorage.setItem(animationKey(), String(target.checked));
    else {
      state.otterAnimations = target.checked;
      save();
    }
    return;
  }
  const {habit, partner} = target.dataset;
  if (habit === undefined) return;
  const day = target.closest('[data-routine-day]')?.dataset.routineDay;
  if (!day || !partners().includes(partner) || day > today() || !canEdit(partner)) return;
  if (page === 'nook' && day !== today()) {
    refreshCalendarDay();
    if (target.isConnected) target.checked = Boolean(routineLog(day, partner)[habit]);
    return;
  }
  await saveRoutine(day, partner, habit, target.checked);
});

screen.addEventListener('submit', async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.target));
  if (sync && event.target.id === 'space-setup') {
    await submitSpace(event.target);
    return;
  }
  if (sync && ['sign-in', 'password-link', 'create-account', 'set-password'].includes(event.target.id)) {
    await submitAuth(event.target, data, event.submitter || event.target.querySelector('[type="submit"], button.primary'));
    return;
  }
  if (saving || (sync && connection !== 'ready')) return;
  const error = (message) => { document.querySelector('#error').textContent = message; };
  switch (event.target.id) {
    case 'profile-photo': {
      const name = profilePartner;
      const removing = event.submitter?.value === 'remove';
      const photo = removing ? null : draftPhoto;
      if (!name || !canEdit(name) || (!removing && !photo)) return;
      if (sync && !await storeChange('profilePhotos', 'upsert', {member_id: member.user_id, photo})) return;
      state.profilePhotos = {...state.profilePhotos, [name]: photo};
      profilePartner = null;
      draftPhoto = null;
      page = 'profile';
      report(photo ? 'Profile photo saved.' : 'Profile photo removed.');
      break;
    }
    case 'event': {
      if (!data.title.trim()) return error('Enter an event name.');
      if (![...partners(), 'Together'].includes(data.owner)) return error('Choose who the event is for.');
      if (!data.date) return error('Choose a date.');
      const start = data.allDay ? '' : data.start;
      const end = data.allDay ? '' : data.end;
      if (!data.allDay && !start) return error('Choose a start time.');
      if (end && end <= start) return error('End time must be after start time.');
      const previous = state.events.find(({id}) => id === editing);
      if (editing && !previous) return error('This event is no longer available.');
      const item = {id: editing || crypto.randomUUID(), title: data.title.trim(), date: data.date, start, end, owner: data.owner};
      const values = eventValues(item);
      const saved = previous
        ? await storeChange('events', 'update', values, item.id, eventValues(previous))
        : await storeChange('events', 'insert', {...values, id: item.id}, item.id);
      if (!saved) return;
      if (previous) state.events = state.events.map((old) => old.id === item.id ? item : old);
      else state.events.push(item);
      plannerDate = item.date;
      editing = null;
      page = 'planner';
      break;
    }
    case 'checkin': {
      const {author, week: weekStart} = event.target.dataset;
      if (!partners().includes(author) || !canEdit(author)) return;
      const answer = data.answer.trim();
      if (!answer) return error('Write an answer before sharing.');
      if (!await storeChange('answers', 'upsert', {week_start: weekStart, author_id: member?.user_id, answer})) return;
      state.answers[weekStart] = {...state.answers[weekStart], [author]: answer};
      answerAuthor = null;
      break;
    }
    case 'edit-milestone': {
      const title = data.title.trim();
      if (!title) return error('Enter a milestone.');
      const item = state.milestones[goal].find(({id}) => id === editing);
      if (!item) return error('This milestone is no longer available.');
      if (title !== item.title && !await storeChange('milestones', 'update', {title}, item.id, {title: item.title})) return;
      item.title = title;
      editing = null;
      page = 'goal';
      break;
    }
    case 'milestone': {
      if (!data.title.trim()) return error('Enter a milestone.');
      const item = {id: crypto.randomUUID(), title: data.title.trim(), done: null};
      if (!await storeChange('milestones', 'insert', {...item, goal})) return;
      state.milestones[goal].push(item);
      break;
    }
  }
  save();
  render();
  if (sync && event.target.id === 'checkin') void refreshShared();
});

render();

function refreshVisibleApp() {
  if (document.hidden) return;
  refreshCalendarDay();
  if (sync) void refreshShared();
}

document.addEventListener('visibilitychange', refreshVisibleApp);
setInterval(refreshVisibleApp, 30000);

if (sync) {
  sync.connect().then(async ({session, setupPassword, linkFailed}) => {
    sync.onSessionChange(showSession);
    await showSession(session, {setupPassword});
    if (linkFailed && !session) reportError('This email link is expired or already used. Request a new one below.');
  }).catch(() => {
    connection = 'error';
    render();
    reportError('Check the Supabase project URL and publishable key, then refresh.');
  });

  window.addEventListener('online', refreshVisibleApp);
}
