function dateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localDateKey(epochSeconds) {
  return dateKey(new Date(Number(epochSeconds) * 1000));
}

function renderCalendar(container, month, jobs, onEdit) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = new Date(first);
  start.setDate(first.getDate() - ((first.getDay() + 6) % 7));
  const monthLabel = month.toLocaleDateString([], { month: "long", year: "numeric" });
  container.querySelector("[data-calendar-month]").textContent = monthLabel;
  const grid = container.querySelector("[data-calendar-grid]");
  grid.replaceChildren();

  const scheduledJobs = jobs.filter((job) =>
    ["pending", "processing", "uploading"].includes(job.status) && Number(job.scheduled_at) > 0
  );
  const today = dateKey(new Date());
  for (let index = 0; index < 42; index++) {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
    const key = dateKey(day);
    const cell = document.createElement("article");
    cell.className = "schedule-calendar-day";
    if (day.getMonth() !== month.getMonth()) cell.classList.add("outside-month");
    if (key === today) cell.classList.add("is-today");
    const heading = document.createElement("button");
    heading.type = "button";
    heading.className = "schedule-calendar-date";
    heading.dataset.calendarDate = key;
    heading.textContent = String(day.getDate());
    heading.setAttribute("aria-label", `Show uploads scheduled for ${day.toLocaleDateString()}`);
    cell.appendChild(heading);

    const dayJobs = scheduledJobs
      .filter((job) => localDateKey(job.scheduled_at) === key)
      .sort((a, b) => Number(a.scheduled_at) - Number(b.scheduled_at));
    for (const job of dayJobs) {
      const event = document.createElement("button");
      event.type = "button";
      event.className = "schedule-calendar-event";
      const time = new Date(Number(job.scheduled_at) * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      event.textContent = `${time} · ${job.title || "Untitled video"}`;
      event.title = "Open this upload to edit its schedule";
      event.setAttribute("aria-label", `${time}: ${job.title || "Untitled video"}. Edit schedule`);
      event.addEventListener("click", () => onEdit(job.id));
      cell.appendChild(event);
    }
    grid.appendChild(cell);
  }
}

export function initScheduleWorkspace({ getJobs, onEdit }) {
  const container = document.getElementById("calendar");
  if (!container) return;
  let month = new Date();
  month = new Date(month.getFullYear(), month.getMonth(), 1);
  const render = () => renderCalendar(container, month, getJobs(), onEdit);
  container.querySelector("[data-calendar-previous]").addEventListener("click", () => {
    month = new Date(month.getFullYear(), month.getMonth() - 1, 1);
    render();
  });
  container.querySelector("[data-calendar-next]").addEventListener("click", () => {
    month = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    render();
  });
  container.querySelector("[data-calendar-today]").addEventListener("click", () => {
    const today = new Date();
    month = new Date(today.getFullYear(), today.getMonth(), 1);
    render();
  });
  container.addEventListener("click", (event) => {
    if (event.target.closest(".schedule-calendar-event")) return;
    const day = event.target.closest("[data-calendar-date]");
    if (!day) return;
    const queueDate = document.getElementById("queueDate");
    queueDate.value = day.dataset.calendarDate;
    window.location.hash = "#queue";
    queueDate.dispatchEvent(new Event("change", { bubbles: true }));
  });
  render();
  return render;
}
