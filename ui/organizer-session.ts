const key = "smart-imaging.organizer";

export function organizerSession() {
  try {
    return sessionStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

export function rememberOrganizer(token: string, tab: Window = window) {
  try {
    if (token) tab.sessionStorage.setItem(key, token);
    else tab.sessionStorage.removeItem(key);
  } catch {
    // Storage can be disabled. The dashboard still works in memory.
  }
}
