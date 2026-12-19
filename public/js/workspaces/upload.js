export function normalizeHashtags(value) {
  return String(value || "")
    .split(/[\s,]+/)
    .map((tag) => tag.replace(/^#+/, "#"))
    .filter((tag) => /^#\S+/.test(tag))
    .join(" ");
}

export function isCaptionWithinLimit(platform, description, hashtags = "") {
  if (platform === "youtube") {
    const normalized = normalizeHashtags(hashtags);
    const publishedDescription = `${description}${normalized ? `\n\n${normalized}` : ""}`;
    return publishedDescription.length <= 5000;
  }
  if (platform === "instagram") return description.length <= 2200;
  return true;
}

export function updateCaptionCounter(counter, description, platforms, hashtags = "") {
  const counts = [];
  let valid = true;
  if (platforms.some((platform) => platform.startsWith("youtube:"))) {
    const normalized = normalizeHashtags(hashtags);
    const length = description.length + (normalized ? normalized.length + 2 : 0);
    counts.push(`YouTube description incl. hashtags: ${length} / 5000`);
    valid &&= length <= 5000;
  }
  if (platforms.some((platform) => platform.startsWith("instagram:"))) {
    counts.push(`Instagram caption: ${description.length} / 2200`);
    valid &&= description.length <= 2200;
  }
  if (!counts.length) counts.push(`${description.length} characters`);

  counter.textContent = counts.join(" · ");
  counter.classList.toggle("is-over-limit", !valid);
  return valid;
}
