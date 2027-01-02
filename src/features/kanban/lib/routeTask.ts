/** A runner-up the router also weighed; the picker shows the first one beside the pick. */
export interface RouteAlternative {
  agentId: string;
  reason?: string;
}

/** The server's pick for who does a task, from the agents' real role descriptions (model first, then role keywords). */
export interface RouteAnswer {
  agentId: string | null;
  source: 'model' | 'keywords' | 'none';
  reason?: string;
  /** How sure the router is of `agentId`, 0–1; the picker preselects only at or above its threshold. */
  confidence?: number;
  /** The runner-up ("top two"), best first, never repeating `agentId`. */
  alternatives?: RouteAlternative[];
}

/** An attachment the card carries; only its name and type reach the router, never the bytes. */
export interface RouteAttachment {
  name: string;
  mime?: string;
}

export interface RouteRequest {
  description?: string;
  attachments?: readonly RouteAttachment[];
  signal?: AbortSignal;
}

export async function fetchRoute(title: string, agents: readonly string[], request: RouteRequest = {}): Promise<RouteAnswer | null> {
  try {
    const res = await fetch('/api/kanban/route', {
      method: 'POST', signal: request.signal, cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, description: request.description, attachments: request.attachments, agents }),
    });
    if (!res.ok) return null;
    const body = await res.json() as RouteAnswer;
    return body && typeof body === 'object' ? body : null;
  } catch {
    return null;
  }
}
