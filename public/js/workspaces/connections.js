export function initConnectionsWorkspace(refreshConnections) {
  let loaded = false;
  const refreshOnConnectionsPage = () => {
    if (window.location.hash !== "#channels" || loaded) return;
    loaded = true;
    refreshConnections();
  };
  window.addEventListener("hashchange", refreshOnConnectionsPage);
  document.getElementById("connectionsLink")?.addEventListener("click", () => {
    loaded = false;
  });
}
