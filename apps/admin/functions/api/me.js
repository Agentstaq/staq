export function onRequestGet({ data }) {
  const { email, expiresAt } = data.admin;
  return new Response(JSON.stringify({ email, expiresAt }), { headers: { "Content-Type": "application/json" } });
}
