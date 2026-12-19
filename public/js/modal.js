let confirmationDialog;

function getDialog() {
  if (confirmationDialog) return confirmationDialog;

  confirmationDialog = document.createElement("dialog");
  confirmationDialog.className = "confirmation-dialog";
  confirmationDialog.innerHTML = `
    <form method="dialog">
      <h2 data-confirm-title></h2>
      <p data-confirm-message></p>
      <div class="confirmation-actions">
        <button type="button" class="btn-ghost" data-confirm-cancel>Cancel</button>
        <button type="button" class="btn-primary" data-confirm-accept>Continue</button>
      </div>
    </form>`;
  document.body.appendChild(confirmationDialog);
  return confirmationDialog;
}

export function confirmAction(message, { title = "Please confirm", confirmLabel = "Continue", danger = false } = {}) {
  const dialog = getDialog();
  const titleElement = dialog.querySelector("[data-confirm-title]");
  const messageElement = dialog.querySelector("[data-confirm-message]");
  const accept = dialog.querySelector("[data-confirm-accept]");
  const cancel = dialog.querySelector("[data-confirm-cancel]");

  titleElement.textContent = title;
  messageElement.textContent = message;
  accept.textContent = confirmLabel;
  accept.classList.toggle("btn-danger", danger);

  return new Promise((resolve) => {
    const finish = (result) => {
      accept.removeEventListener("click", acceptAction);
      cancel.removeEventListener("click", cancelAction);
      dialog.removeEventListener("close", closeAction);
      resolve(result);
    };
    const acceptAction = () => {
      dialog.close("confirm");
      finish(true);
    };
    const cancelAction = () => {
      dialog.close("cancel");
      finish(false);
    };
    const closeAction = () => finish(dialog.returnValue === "confirm");

    accept.addEventListener("click", acceptAction);
    cancel.addEventListener("click", cancelAction);
    dialog.addEventListener("close", closeAction);
    dialog.showModal();
    cancel.focus();
  });
}
