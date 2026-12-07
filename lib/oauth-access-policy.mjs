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
