/** The server's pick for who does a task, from the agents' real role descriptions (model first, then role keywords). */
export interface RouteAnswer {
  agentId: string | null;
  source: 'model' | 'keywords' | 'none';
  reason?: string;
}

export async function fetchRoute(title: string, agents: readonly string[], signal?: AbortSignal): Promise<RouteAnswer | null> {
  try {
    const res = await fetch('/api/kanban/route', {
      method: 'POST', signal, cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, agents }),
    });
    if (!res.ok) return null;
    const body = await res.json() as RouteAnswer;
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}
