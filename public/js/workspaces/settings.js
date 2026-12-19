export function initSettingsWorkspace() {
  const toggle = document.getElementById("themeToggle");
  const syncThemeButton = () => {
    toggle.textContent = document.documentElement.classList.contains("dark") ? "☀" : "☾";
  };
  const savedTheme = localStorage.getItem("movietrendz-theme");
  if (savedTheme === "dark") document.documentElement.classList.add("dark");
  syncThemeButton();
  toggle.addEventListener("click", () => {
    document.documentElement.classList.toggle("dark");
    localStorage.setItem("movietrendz-theme", document.documentElement.classList.contains("dark") ? "dark" : "light");
    syncThemeButton();
  });
}
