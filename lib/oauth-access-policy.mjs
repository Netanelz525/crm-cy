export function institutionPolicyForClient(raw, clientId) {
  try {
    const clients = JSON.parse(raw || "[]");
    if (!Array.isArray(clients) || typeof clientId !== "string" || !clientId) return null;
    const matches = clients.filter(client => client?.clientId === clientId);
    if (matches.length !== 1) return null;
    const { institutions } = matches[0];
    if (!Array.isArray(institutions) || !institutions.length ||
        institutions.some(code => typeof code !== "string" || !/^[A-Z0-9_]{1,32}$/.test(code))) return null;
    return new Set(institutions);
  } catch {
    return null;
  }
}

export function clientAllowsDeviceName(raw, clientId) {
  if (!institutionPolicyForClient(raw, clientId)) return false;
  return JSON.parse(raw).find(client => client?.clientId === clientId)?.includeName === true;
}

export function parseOAuthAccessSettings(raw) {
  const clients = JSON.parse(raw);
  if (!Array.isArray(clients) || clients.length > 100) throw new Error("Invalid clients");
  const ids = new Set();
  return clients.map(client => {
    const { clientId, institutions, includeName } = client || {};
    if (typeof clientId !== "string" || !/^[A-Za-z0-9._-]{1,200}$/.test(clientId) || ids.has(clientId) ||
        !Array.isArray(institutions) || !institutions.length || institutions.length > 100 ||
        institutions.some(code => typeof code !== "string" || !/^[A-Z0-9_]{1,32}$/.test(code)) ||
        (includeName !== undefined && typeof includeName !== "boolean")) {
      throw new Error("Invalid client");
    }
    ids.add(clientId);
    return { clientId, institutions: [...new Set(institutions)], includeName: includeName === true };
  });
}
