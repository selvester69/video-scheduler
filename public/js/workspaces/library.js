export function initLibraryWorkspace({ loadYoutube, loadFacebook, loadInstagram }) {
  const loadActive = () => {
    if (!document.getElementById("instagramInsights").hidden) return loadInstagram();
    if (!document.getElementById("facebookInsights").hidden) return loadFacebook();
    return loadYoutube();
  };
  document.getElementById("insightsDays")?.addEventListener("change", loadActive);
  document.getElementById("insightsChannel")?.addEventListener("change", loadYoutube);
  document.getElementById("facebookInsightsPage")?.addEventListener("change", loadFacebook);
  document.getElementById("instagramInsightsAccount")?.addEventListener("change", loadInstagram);

  document.querySelectorAll("[data-insights-provider]").forEach((button) => {
    button.addEventListener("click", () => {
      const provider = button.dataset.insightsProvider;
      document.querySelectorAll("[data-insights-provider]").forEach((tab) => {
        tab.setAttribute("aria-selected", String(tab === button));
      });
      document.getElementById("youtubeInsights").hidden = provider !== "youtube";
      document.getElementById("facebookInsights").hidden = provider !== "facebook";
      document.getElementById("instagramInsights").hidden = provider !== "instagram";
      if (provider === "facebook") loadFacebook();
      else if (provider === "instagram") loadInstagram();
      else loadYoutube();
    });
  });
}
