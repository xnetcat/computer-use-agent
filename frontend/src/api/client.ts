/**
 * API client for the backend
 */

const API_URL = import.meta.env.VITE_API_URL || "";

interface RequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

// Custom error class for API errors with code support
export class ApiError extends Error {
  code?: string;
  status: number;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

class ApiClient {
  private token: string | null = null;

  setToken(token: string | null) {
    this.token = token;
    if (token) {
      localStorage.setItem("token", token);
    } else {
      localStorage.removeItem("token");
    }
  }

  getToken(): string | null {
    if (!this.token) {
      this.token = localStorage.getItem("token");
    }
    return this.token;
  }

  private getHeaders(isFormData: boolean = false): Record<string, string> {
    const headers: Record<string, string> = {};
    const token = this.getToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    if (!isFormData) {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  }

  private async handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ detail: "Request failed" }));

      // Handle structured error responses with code field
      const detail = error.detail;
      if (typeof detail === "object" && detail !== null) {
        throw new ApiError(
          detail.message || "Request failed",
          response.status,
          detail.code
        );
      }
      throw new ApiError(
        typeof detail === "string" ? detail : "Request failed",
        response.status
      );
    }

    if (response.status === 204) {
      return {} as T;
    }

    return response.json();
  }

  private async request<T>(
    endpoint: string,
    options: RequestOptions = {}
  ): Promise<T> {
    const headers: Record<string, string> = {
      ...this.getHeaders(), // Use getHeaders for JSON requests
      ...options.headers, // Allow overriding headers
    };

    const response = await fetch(`${API_URL}${endpoint}`, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });

    if (!response.ok) {
      const error = await response
        .json()
        .catch(() => ({ detail: "Request failed" }));

      // Handle structured error responses with code field
      const detail = error.detail;
      if (typeof detail === "object" && detail !== null) {
        throw new ApiError(
          detail.message || "Request failed",
          response.status,
          detail.code
        );
      }
      throw new ApiError(
        typeof detail === "string" ? detail : "Request failed",
        response.status
      );
    }

    if (response.status === 204) {
      return {} as T;
    }

    return response.json();
  }

  async uploadFile(
    sessionId: string,
    file: File
  ): Promise<{ status: string; path: string; filename: string }> {
    const formData = new FormData();
    formData.append("file", file);
    const response = await fetch(
      `${API_URL}/api/sessions/${sessionId}/upload`,
      {
        method: "POST",
        headers: this.getHeaders(true),
        body: formData,
      }
    );
    return this.handleResponse(response);
  }

  // Auth endpoints
  async register(email: string, password: string) {
    const data = await this.request<{ access_token: string }>(
      "/auth/register",
      {
        method: "POST",
        body: { email, password },
      }
    );
    this.setToken(data.access_token);
    return data;
  }

  async login(email: string, password: string) {
    const data = await this.request<{ access_token: string }>("/auth/login", {
      method: "POST",
      body: { email, password },
    });
    this.setToken(data.access_token);
    return data;
  }

  async getMe() {
    return this.request<{ id: string; email: string; max_sessions: number }>(
      "/auth/me"
    );
  }

  logout() {
    this.setToken(null);
  }

  // Session endpoints
  async getSessions() {
    return this.request<{ sessions: Session[]; total: number }>(
      "/api/sessions"
    );
  }

  async createSession(title?: string, fromSessionId?: string) {
    return this.request<Session>("/api/sessions", {
      method: "POST",
      body: { title, from_session_id: fromSessionId },
    });
  }

  async getSession(sessionId: string) {
    return this.request<Session>(`/api/sessions/${sessionId}`);
  }

  async deleteSession(sessionId: string) {
    return this.request<void>(`/api/sessions/${sessionId}`, {
      method: "DELETE",
    });
  }

  async restartSession(sessionId: string) {
    return this.request<Session>(`/api/sessions/${sessionId}/restart`, {
      method: "POST",
    });
  }

  // Message endpoints
  async getMessages(sessionId: string) {
    return this.request<{ messages: Message[]; total: number }>(
      `/api/sessions/${sessionId}/messages`
    );
  }

  async sendMessage(sessionId: string, content: string) {
    return this.request<Message>(`/api/sessions/${sessionId}/messages`, {
      method: "POST",
      body: { content },
    });
  }

  // WebSocket URL
  getWebSocketUrl(sessionId: string): string {
    const token = this.getToken();
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    // If API_URL is absolute
    if (API_URL.startsWith("http")) {
      const url = new URL(API_URL);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      return `${url.origin}/api/sessions/${sessionId}/ws?token=${token}`;
    }
    // Relative or just host
    const host = API_URL || window.location.host;
    return `${protocol}//${host}/api/sessions/${sessionId}/ws?token=${token}`;
  }

  // SSE stream URL - DEPRECATED (kept for fallback/compat if needed temporarily)
  getStreamUrl(sessionId: string): string {
    const token = this.getToken();
    return `${API_URL}/api/sessions/${sessionId}/stream?token=${token}`;
  }

  // Timeline endpoints
  async getTimeline(sessionId: string) {
    return this.request<TimelineEvent[]>(`/api/sessions/${sessionId}/timeline`);
  }

  // Update session
  async updateSession(sessionId: string, data: { is_keep_alive: boolean }) {
    return this.request<Session>(`/api/sessions/${sessionId}`, {
      method: "PATCH",
      body: data,
    });
  }

  // Rename session
  async renameSession(sessionId: string, title: string) {
    return this.request<Session>(`/api/sessions/${sessionId}`, {
      method: "PATCH",
      body: { title },
    });
  }

  // Touch session (reset idle timer)
  async touchSession(sessionId: string) {
    return this.request<void>(`/api/sessions/${sessionId}/touch`, {
      method: "POST",
    });
  }

  // Agent health check
  async checkAgentHealth(sessionId: string) {
    return this.request<{ healthy: boolean; reason?: string; status?: any }>(
      `/api/sessions/${sessionId}/agent-health`
    );
  }

  // Get SSE stream URL for a session
  getSSEUrl(sessionId: string): string {
    const token = this.token;
    const baseUrl = API_URL || "";
    return `${baseUrl}/api/sessions/${sessionId}/stream?token=${encodeURIComponent(
      token || ""
    )}`;
  }
}

export interface TimelineEvent {
  id: string;
  type: string;
  timestamp: string;
  data: any;
}

// Types
export interface Session {
  id: string;
  title: string | null;
  status: string;
  container_id: string | null;
  vnc_port: number | null;
  novnc_port: number | null;
  vnc_url: string | null;
  novnc_url: string | null;
  // agent_port is not exposed - backend handles all agent communication
  created_at: string;
  updated_at: string;
  last_active_at: string;
  is_keep_alive: boolean;
  summary: string | null;
}

// Message part types for structured content (text, tool_use, tool_result)
export type MessagePart =
  | { type: "text"; text: string }
  | { type: "tool_use"; tool_use_id: string; name: string; input: unknown }
  | {
      type: "tool_result";
      tool_use_id: string;
      output: string;
      image?: string;
    };

export interface Message {
  id: string;
  session_id: string;
  role: string;
  content: unknown; // Legacy field for backward compatibility
  parts?: MessagePart[]; // New structured parts field
  metadata: unknown;
  created_at: string;
  isStreaming?: boolean; // True while this message is actively streaming
}

export const api = new ApiClient();
