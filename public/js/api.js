export const API = "/api";

export async function api(url, options = {}) {
  const response = await fetch(url, options);
  if (response.status === 401) {
    window.location.href = "/login";
    throw new Error("not authenticated");
  }
  return response;
}
