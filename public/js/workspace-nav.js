export const WORKSPACES = [
  { label: "Home", href: "#desk", sections: ["desk"] },
  { label: "Upload", href: "#upload", sections: ["upload", "compose", "bulk-upload"] },
  { label: "Schedule", href: "#queue", sections: ["queue", "calendar", "history", "audit-log"] },
  { label: "Automations", href: "#rotation", sections: ["rotation", "orchestrator"] },
  { label: "Library", href: "#media", sections: ["media", "review", "insights"] },
  { label: "Connections", href: "#channels", sections: ["channels"] },
  { label: "Settings & Ops", href: "#settings", sections: ["settings", "system-status", "explorer"] },
];

const SUBNAV = {
  Schedule: [
    ["#queue", "Upcoming"],
    ["#calendar", "Calendar"],
    ["#history", "History"],
    ["#audit-log", "Audit log"],
  ],
  Automations: [
    ["#rotation", "Folder rotation"],
    ["#orchestrator", "Task viewer"],
  ],
  Library: [
    ["#media", "Media"],
    ["#review", "Review"],
    ["#insights", "Insights"],
  ],
  "Settings & Ops": [
    ["#settings", "Preferences"],
    ["#system-status", "System health"],
    ["#explorer", "Database explorer"],
  ],
};

export function workspaceForHash(hash) {
  const section = hash.replace(/^#/, "");
  return WORKSPACES.find((workspace) => workspace.sections.includes(section)) || WORKSPACES[0];
}

export function syncWorkspaceNav(hash, nav, subnav) {
  const workspace = workspaceForHash(hash);
  nav.querySelectorAll("[data-workspace]").forEach((link) => {
    const active = link.dataset.workspace === workspace.label;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });

  const links = SUBNAV[workspace.label] || [];
  subnav.replaceChildren();
  subnav.hidden = links.length === 0;
  for (const [href, label] of links) {
    const link = document.createElement("a");
    link.href = href;
    link.textContent = label;
    if (href === hash || (hash === "#compose" && href === "#upload") || (hash === "#bulk-upload" && href === "#upload")) {
      link.setAttribute("aria-current", "page");
    }
    subnav.appendChild(link);
  }
}
