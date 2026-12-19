export async function renderRotationSlots(container, ruleId, api, onEdit) {
  container.textContent = "Loading upcoming slots…";
  try {
    const response = await api(`/api/rules/${encodeURIComponent(ruleId)}/slots?count=8`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Could not load upcoming slots");

    const list = document.createElement("ol");
    list.className = "rotation-slot-list";
    for (const slot of result.slots) {
      const item = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = new Date(Number(slot.slot) * 1000).toLocaleString();
      const status = document.createElement("span");
      status.className = slot.assigned ? "pill done" : "pill";
      status.textContent = slot.assigned ? "Assigned" : "Open";
      item.append(label, status);
      if (slot.jobId) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "btn-ghost";
        edit.textContent = "Edit upload";
        edit.addEventListener("click", () => onEdit(slot.jobId));
        item.appendChild(edit);
      }
      list.appendChild(item);
    }
    container.replaceChildren(list);
  } catch (error) {
    if (error.message === "not authenticated") return;
    container.textContent = `Could not load upcoming slots: ${error.message}`;
    container.classList.add("rotation-slot-error");
  }
}
