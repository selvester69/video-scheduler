export function initHomeWorkspace() {
  const upload = () => { window.location.hash = "#upload"; };
  document.getElementById("dashboardNewUpload")?.addEventListener("click", upload);
}
