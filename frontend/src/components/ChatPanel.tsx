import { useState, useRef, useEffect } from "react";
import { Message, api } from "@/api/client";
import { StreamEvent } from "@/hooks/useSessions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Send,
  User,
  Bot,
  Wrench,
  AlertCircle,
  Box,
  Terminal,
  Paperclip,
  Loader2,
  Download,
  FileIcon,
  CheckCircle,
  Clock,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Response } from "@/components/ai/response";
// import { useAuth } from "@/context/AuthContext"; // unused

import { ConnectionStatus } from "@/hooks/useSessions";

interface ChatPanelProps {
  messages: Message[];
  streamEvents: StreamEvent[];
  streamingMessage?: Message | null;
  onSendMessage: (content: string) => void;
  sessionActive: boolean;
  sessionId: string;
  agentReady?: boolean;
  sessionConcluded?: boolean;
  connectionStatus?: ConnectionStatus;
  sessionTitle?: string;
  isTypingTitle?: boolean;
  sessionStatus?: string;
}

export function ChatPanel({
  messages,
  streamEvents,
  streamingMessage,
  onSendMessage,
  sessionActive,
  sessionId,
  agentReady = true,
  sessionConcluded = false,
  connectionStatus = "disconnected",
  sessionTitle = "Chat",
  isTypingTitle = false,
  sessionStatus,
}: ChatPanelProps) {
  const [input, setInput] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  /* Message Queue State */
  const [queue, setQueue] = useState<string[]>([]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, streamEvents, streamingMessage]);

  // Detect typing indicator from stream events
  useEffect(() => {
    const thinkingIndex = streamEvents.findIndex((e) => e.type === "thinking");
    if (thinkingIndex >= 0) {
      const hasCompleteAfter = streamEvents
        .slice(thinkingIndex)
        .some((e) => e.type === "complete" || e.type === "error");
      setIsTyping(!hasCompleteAfter);
    } else {
      setIsTyping(false);
    }
  }, [streamEvents]);

  const canSendMessage =
    sessionActive &&
    agentReady &&
    !sessionConcluded &&
    sessionStatus !== "ERROR" &&
    connectionStatus === "connected" &&
    !streamingMessage &&
    !isTyping;

  /* Message Queue Logic */
  const addToQueue = (msg: string) => {
    setQueue((prev) => [...prev, msg]);
  };

  const removeFromQueue = (index: number) => {
    setQueue((prev) => prev.filter((_, i) => i !== index));
  };

  const sendFromQueue = (index: number) => {
    const msg = queue[index];
    if (canSendMessage) {
      onSendMessage(msg);
      removeFromQueue(index);
    }
  };

  const handleEditQueueItem = (index: number) => {
    setInput(queue[index]);
    removeFromQueue(index);
    fileInputRef.current?.focus();
  };

  // Auto-send from queue when agent becomes ready
  useEffect(() => {
    if (queue.length > 0 && canSendMessage) {
      const msg = queue[0];
      // Small delay to ensure state is stable
      const timer = setTimeout(() => {
        onSendMessage(msg);
        removeFromQueue(0);
      }, 100);
      return () => clearTimeout(timer);
    }
  }, [queue, canSendMessage, onSendMessage]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;

    if (canSendMessage) {
      onSendMessage(input.trim());
      setInput("");
    } else {
      // Queue the message if agent is busy
      addToQueue(input.trim());
      setInput("");
    }
  };

  const handleFileSelect = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !sessionId) return;

    setIsUploading(true);
    try {
      const result = await api.uploadFile(sessionId, file);

      // Determine file type for context
      const fileType = file.type || "unknown";
      const fileSize = (file.size / 1024).toFixed(1);

      // Send a descriptive message to the agent about the upload
      const uploadMessage = `I've uploaded a file to the container:
- **Filename:** ${file.name}
- **Type:** ${fileType}
- **Size:** ${fileSize} KB
- **Path:** ${result.path}

Please acknowledge this file upload.`;

      onSendMessage(uploadMessage);
    } catch (error) {
      console.error("Upload failed", error);
      // Could show a toast notification here
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  // Helper to identify computer-use tools that should be hidden
  const isComputerUseTool = (toolName?: string) => {
    if (!toolName) return false;
    const toolNameLower = toolName.toLowerCase();

    // Exact matches
    const hiddenTools = [
      "computer",
      "screenshot",
      "bash",
      "str_replace_editor",
      "str_replace_based_edit_tool",
      "text_editor",
      "session_rename",
      "file_transfer",
    ];

    if (hiddenTools.includes(toolNameLower)) return true;

    // Partial matches for tool names containing these keywords
    const hiddenKeywords = ["computer", "bash", "editor", "screenshot"];
    return hiddenKeywords.some((keyword) => toolNameLower.includes(keyword));
  };

  const renderMessageParts = (parts: any[]) => {
    return (
      <div className="flex flex-col gap-2 w-full min-w-0">
        {parts.map((part, partIndex) => {
          if (part.type === "text") {
            return (
              <div key={partIndex} className="leading-relaxed">
                <Response>{part.text}</Response>
              </div>
            );
          } else if (part.type === "tool_use") {
            // Hide computer-use tools
            if (isComputerUseTool(part.name)) return null;
            return (
              <div
                key={partIndex}
                className="mt-2 p-2 bg-muted/30 rounded-md border text-left w-full"
              >
                <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
                  <Terminal className="h-3 w-3" />
                  <span>Tool: {part.name}</span>
                </div>
                <pre className="text-xs bg-background/50 p-2 rounded overflow-x-auto break-words whitespace-pre-wrap w-full max-w-full">
                  {typeof part.input === "string"
                    ? part.input
                    : JSON.stringify(part.input, null, 2)}
                </pre>
              </div>
            );
          } else if (part.type === "tool_result") {
            // Hide computer-use tool outputs
            if (isComputerUseTool(part.tool_use_id || part.name)) {
              return null;
            }
            // Hide screenshots and other computer tool outputs with images
            if (part.image || part.base64_image) {
              return null;
            }
            // Hide session rename outputs
            if (
              typeof part.output === "string" &&
              (part.output.startsWith("Session renamed to: ") ||
                part.output.startsWith("Failed to rename session:"))
            ) {
              return null;
            }
            // Hide empty or whitespace-only outputs
            const outputText =
              typeof part.output === "string" ? part.output.trim() : "";
            if (!outputText || outputText === "") {
              return null;
            }
            return (
              <div
                key={partIndex}
                className="mt-2 p-2 bg-green-50 dark:bg-green-950/30 rounded-md border border-green-200 dark:border-green-800 text-left w-full"
              >
                <div className="flex items-center gap-2 text-xs text-green-700 dark:text-green-300 mb-1">
                  <CheckCircle className="h-3 w-3" />
                  <span>Tool Output</span>
                </div>
                {part.image && (
                  <img
                    src={`data:image/png;base64,${part.image}`}
                    alt="Tool result"
                    className="max-w-full rounded mb-2"
                  />
                )}
                <pre className="text-xs bg-background/50 p-2 rounded overflow-x-auto max-h-40 break-words whitespace-pre-wrap w-full max-w-full">
                  {part.output}
                </pre>
              </div>
            );
          } else if (part.type === "file_transfer") {
            const fileData = part as {
              filename: string;
              mime_type: string;
              base64_data: string;
              output: string;
            };

            const handleDownload = () => {
              const link = document.createElement("a");
              link.href = `data:${fileData.mime_type};base64,${fileData.base64_data}`;
              link.download = fileData.filename;
              document.body.appendChild(link);
              link.click();
              document.body.removeChild(link);
            };

            // Format file size
            const fileSizeBytes = Math.ceil(
              (fileData.base64_data || "").length * 0.75
            );
            const fileSize =
              fileSizeBytes > 1024 * 1024
                ? `${(fileSizeBytes / 1024 / 1024).toFixed(1)} MB`
                : `${(fileSizeBytes / 1024).toFixed(1)} KB`;

            return (
              <div
                key={partIndex}
                className="mt-2 p-3 bg-purple-50 dark:bg-purple-950/20 rounded-md border border-purple-200 dark:border-purple-800 text-left w-full max-w-full"
              >
                <div className="flex items-center gap-2 text-xs text-purple-700 dark:text-purple-300 mb-2">
                  <CheckCircle className="h-3 w-3" />
                  <span>File Transfer</span>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="h-10 w-10 rounded-lg bg-purple-500/10 flex items-center justify-center shrink-0">
                      <FileIcon className="h-5 w-5 text-purple-500" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium text-sm truncate text-purple-900 dark:text-purple-100">
                        {fileData.filename}
                      </p>
                      <p className="text-xs text-purple-700/70 dark:text-purple-300/70">
                        {fileData.mime_type} • {fileSize}
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleDownload}
                    className="shrink-0 gap-2 border-purple-200 dark:border-purple-800 hover:bg-purple-100 dark:hover:bg-purple-900/40 text-purple-700 dark:text-purple-300"
                  >
                    <Download className="h-4 w-4" />
                    Download
                  </Button>
                </div>
                {fileData.output && (
                  <p className="mt-2 text-xs text-purple-700/70 dark:text-purple-300/70 break-words">
                    {fileData.output}
                  </p>
                )}
              </div>
            );
          }
          return null;
        })}
      </div>
    );
  };

  const renderMessage = (message: Message) => {
    // Check for explicit parts (from streaming or mapped)
    if (message.parts && message.parts.length > 0) {
      return renderMessageParts(message.parts);
    }

    // Check for parts in content (from DB persistence)
    if (
      message.content &&
      typeof message.content === "object" &&
      (message.content as any).type === "parts" &&
      Array.isArray((message.content as any).parts)
    ) {
      return renderMessageParts((message.content as any).parts);
    }

    // Fallback to legacy content rendering
    return renderMessageContent(message.content, message.role === "USER");
  };

  const renderMessageContent = (
    content: unknown,
    isUser: boolean = false
  ): React.ReactNode => {
    let text: string;
    if (typeof content === "string") {
      text = content;
    } else if (typeof content === "object" && content !== null) {
      const obj = content as Record<string, unknown>;
      if ("text" in obj) {
        text = String(obj.text);
      } else if ("type" in obj && obj.type === "text" && "text" in obj) {
        text = String(obj.text);
      } else {
        text = JSON.stringify(content, null, 2);
      }
    } else {
      text = String(content);
    }

    // Use plain text for user messages, markdown for assistant
    if (isUser) {
      return text;
    }
    return <Response>{text}</Response>;
  };

  const renderStreamEvent = (event: StreamEvent, index: number) => {
    const { type, data } = event;

    switch (type) {
      case "thinking":
        return (
          <div
            key={`stream-${index}`}
            className="flex gap-3 text-sm animate-pulse"
          >
            <div className="h-8 w-8 rounded-full bg-yellow-500/10 flex items-center justify-center shrink-0">
              <span className="text-yellow-600">🤔</span>
            </div>
            <div className="flex-1 space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-xs text-muted-foreground">
                  Thinking Process
                </span>
              </div>
              <div className="rounded-md p-3 bg-yellow-500/5 border border-yellow-500/10">
                <details className="cursor-pointer">
                  <summary className="text-xs text-yellow-600 font-medium">
                    View thought process
                  </summary>
                  <pre className="mt-2 text-xs font-mono whitespace-pre-wrap text-muted-foreground w-full max-w-full break-words">
                    {typeof data === "object" &&
                    data !== null &&
                    "content" in data
                      ? String((data as { content: string }).content)
                      : "Processing..."}
                  </pre>
                </details>
              </div>
            </div>
          </div>
        );
      case "tool_use":
        // Hide computer-use tools
        if (isComputerUseTool((data as any).name)) return null;
        return (
          <div key={`stream-${index}`} className="flex gap-3 text-sm">
            <div className="h-8 w-8 rounded-full bg-blue-500/10 flex items-center justify-center shrink-0">
              <Wrench className="h-4 w-4 text-blue-500" />
            </div>
            <div className="flex-1 space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-xs text-muted-foreground">
                  Tool Use
                </span>
              </div>
              <div className="rounded-md p-3 bg-card border text-card-foreground w-full">
                <details className="cursor-pointer">
                  <summary className="text-xs font-mono font-medium">
                    exec: {(data as any).name || "Unknown"}
                  </summary>
                  <pre className="mt-2 text-xs font-mono whitespace-pre-wrap break-words overflow-auto max-h-[200px] bg-muted/50 p-2 rounded w-full max-w-full">
                    {JSON.stringify(data, null, 2)}
                  </pre>
                </details>
              </div>
            </div>
          </div>
        );
      case "tool_result":
        // Hide computer-use tool outputs
        if (
          isComputerUseTool((data as any).tool_use_id || (data as any).name)
        ) {
          return null;
        }
        // Hide screenshots and other computer tool outputs with images
        if ((data as any).base64_image || (data as any).image) {
          return null;
        }
        const output = (data as any).output || (data as any).content;
        // Hide session rename outputs
        if (
          typeof output === "string" &&
          (output.startsWith("Session renamed to: ") ||
            output.startsWith("Failed to rename session:"))
        ) {
          return null;
        }
        // Hide empty or whitespace-only outputs
        const outputText = typeof output === "string" ? output.trim() : "";
        if (!outputText || outputText === "") {
          return null;
        }
        return (
          <div key={`stream-${index}`} className="flex gap-3 text-sm">
            <div className="h-8 w-8 rounded-full bg-green-500/10 flex items-center justify-center shrink-0">
              <Box className="h-4 w-4 text-green-500" />
            </div>
            <div className="flex-1 space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-xs text-muted-foreground">
                  Tool Output
                </span>
              </div>
              <div className="rounded-md p-3 bg-card border text-card-foreground w-full">
                <details
                  className="cursor-pointer"
                  open={(data as any).base64_image ? true : false}
                >
                  <summary className="text-xs font-medium text-green-600">
                    View Output
                  </summary>
                  {(data as any).base64_image ? (
                    <div className="mt-2 space-y-2">
                      <img
                        src={`data:image/png;base64,${
                          (data as any).base64_image
                        }`}
                        alt="Tool Result"
                        className="max-w-full rounded border bg-muted"
                      />
                      <pre className="text-xs font-mono overflow-auto max-h-[100px] text-muted-foreground">
                        {JSON.stringify(
                          { ...(data as any), base64_image: "(hidden)" },
                          null,
                          2
                        )}
                      </pre>
                    </div>
                  ) : (
                    <pre className="mt-2 text-xs font-mono whitespace-pre-wrap break-words overflow-auto max-h-[200px] bg-muted/50 p-2 rounded w-full max-w-full">
                      {JSON.stringify(data, null, 2)}
                    </pre>
                  )}
                </details>
              </div>
            </div>
          </div>
        );
      case "file_transfer": {
        const fileData = data as {
          filename: string;
          mime_type: string;
          base64_data: string;
          output: string;
        };

        const handleDownload = () => {
          const link = document.createElement("a");
          link.href = `data:${fileData.mime_type};base64,${fileData.base64_data}`;
          link.download = fileData.filename;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
        };

        // Format file size
        const fileSizeBytes = Math.ceil((fileData.base64_data.length * 3) / 4);
        const fileSize =
          fileSizeBytes > 1024 * 1024
            ? `${(fileSizeBytes / 1024 / 1024).toFixed(1)} MB`
            : `${(fileSizeBytes / 1024).toFixed(1)} KB`;

        return (
          <div key={`stream-${index}`} className="flex gap-3 text-sm">
            <div className="h-8 w-8 rounded-full bg-purple-500/10 flex items-center justify-center shrink-0">
              <FileIcon className="h-4 w-4 text-purple-500" />
            </div>
            <div className="flex-1 space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-xs text-muted-foreground">
                  File Transfer
                </span>
              </div>
              <div className="rounded-md p-3 bg-purple-500/5 border border-purple-500/20 w-full max-w-full">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="h-10 w-10 rounded-lg bg-purple-500/10 flex items-center justify-center shrink-0">
                      <FileIcon className="h-5 w-5 text-purple-500" />
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium text-sm truncate">
                        {fileData.filename}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {fileData.mime_type} • {fileSize}
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleDownload}
                    className="shrink-0 gap-2"
                  >
                    <Download className="h-4 w-4" />
                    Download
                  </Button>
                </div>
                {fileData.output && (
                  <p className="mt-2 text-xs text-muted-foreground break-words">
                    {fileData.output}
                  </p>
                )}
              </div>
            </div>
          </div>
        );
      }
      case "text":
        const textContent =
          typeof data === "object" && data !== null
            ? (data as { text?: string; content?: string }).text ||
              (data as { text?: string; content?: string }).content ||
              JSON.stringify(data, null, 2)
            : String(data);
        return (
          <div key={`stream-${index}`} className="flex gap-3 text-sm">
            <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
              <Bot className="h-4 w-4 text-primary" />
            </div>
            <div className="flex-1 space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-xs text-muted-foreground">
                  Assistant
                </span>
              </div>
              <div className="rounded-md p-3 bg-muted/50 text-foreground leading-relaxed">
                <Response>{textContent}</Response>
              </div>
            </div>
          </div>
        );
      case "error":
        return (
          <div key={`stream-${index}`} className="flex gap-3 text-sm">
            <div className="h-8 w-8 rounded-full bg-destructive/10 flex items-center justify-center shrink-0">
              <AlertCircle className="h-4 w-4 text-destructive" />
            </div>
            <div className="flex-1 space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-xs text-destructive">
                  Error
                </span>
              </div>
              <div className="rounded-md p-3 bg-destructive/10 text-destructive leading-relaxed">
                {typeof data === "object" && data !== null && "message" in data
                  ? String((data as { message: string }).message)
                  : String(data)}
              </div>
            </div>
          </div>
        );
      case "complete":
        return null;
      case "system":
        const systemContent =
          typeof data === "object" && data !== null
            ? (data as { content?: string }).content || JSON.stringify(data)
            : String(data);
        return (
          <div key={`stream-${index}`} className="flex gap-3 text-sm">
            <div className="h-8 w-8 rounded-full bg-accent/50 flex items-center justify-center shrink-0">
              <span className="text-lg">💡</span>
            </div>
            <div className="flex-1 space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-xs text-muted-foreground">
                  System
                </span>
              </div>
              <div className="rounded-md p-4 bg-accent/30 border border-accent text-foreground leading-relaxed">
                <Response>{systemContent}</Response>
              </div>
            </div>
          </div>
        );
      default:
        return null;
    }
  };

  const formatTime = (dateString: string) => {
    return new Date(dateString).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  };

  const getStatusBadge = () => {
    // Session error - prioritized
    if (sessionStatus === "ERROR") {
      return (
        <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-destructive/10 text-destructive border border-destructive/20 text-[10px] font-medium uppercase tracking-wider">
          <AlertCircle className="w-3 h-3" />
          Error
        </span>
      );
    }
    // Session concluded - final state
    if (sessionConcluded) {
      return (
        <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-muted text-muted-foreground border border-border text-[10px] font-medium uppercase tracking-wider">
          Concluded
        </span>
      );
    }
    // Agent starting up
    if (!agentReady) {
      return (
        <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-yellow-500/10 text-yellow-500 border border-yellow-500/20 text-[10px] font-medium uppercase tracking-wider">
          <Loader2 className="w-3 h-3 animate-spin" />
          Starting
        </span>
      );
    }
    // Connecting to websocket
    if (connectionStatus === "connecting") {
      return (
        <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-500 border border-blue-500/20 text-[10px] font-medium uppercase tracking-wider">
          <Loader2 className="w-3 h-3 animate-spin" />
          Connecting
        </span>
      );
    }
    // Error state
    if (connectionStatus === "error") {
      return (
        <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-red-500/10 text-red-500 border border-red-500/20 text-[10px] font-medium uppercase tracking-wider">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>
          Error
        </span>
      );
    }
    // User is on the page with active websocket connection = Running
    if (connectionStatus === "connected" && sessionActive) {
      return (
        <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-green-500/10 text-green-500 border border-green-500/20 text-[10px] font-medium uppercase tracking-wider">
          <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse"></span>
          Running
        </span>
      );
    }
    // Session is active but user is not connected = Idle
    if (sessionActive) {
      return (
        <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-yellow-500/10 text-yellow-500 border border-yellow-500/20 text-[10px] font-medium uppercase tracking-wider">
          <span className="w-1.5 h-1.5 rounded-full bg-yellow-500"></span>
          Idle
        </span>
      );
    }
    return null;
  };

  const getPlaceholder = () => {
    if (sessionStatus === "ERROR") return "Session encountered an error";
    if (sessionConcluded) return "Session has ended";
    if (!agentReady) return "Waiting for agent to start...";
    if (!sessionActive) return "Select or create a session";
    return "Type your message...";
  };

  /* ... existing methods ... */

  return (
    <div className="flex flex-col h-full bg-background">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-card/50 backdrop-blur-md sticky top-0 z-10">
        <h3 className="font-semibold text-sm flex items-center gap-2 truncate min-w-0 flex-1">
          <Terminal className="h-4 w-4 text-primary shrink-0" />
          <span className="truncate">
            {sessionTitle}
            {isTypingTitle && (
              <span className="inline-block w-0.5 h-3.5 bg-primary ml-0.5 animate-pulse" />
            )}
          </span>
        </h3>
        {getStatusBadge()}
      </div>

      <div
        className="flex-1 overflow-y-auto overflow-x-hidden pl-4 pr-6 py-4 space-y-4 scroll-smooth [scrollbar-gutter:stable]"
        ref={messagesContainerRef}
      >
        {messages.length === 0 && streamEvents.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center text-muted-foreground p-6">
            <div className="h-14 w-14 rounded-full bg-muted/50 flex items-center justify-center mb-4">
              <Bot className="h-7 w-7 opacity-60" />
            </div>
            <p className="font-medium">No messages yet</p>
            <p className="text-sm mt-1 opacity-70">
              {sessionConcluded
                ? "This session has ended"
                : !agentReady
                ? "Waiting for agent to be ready..."
                : sessionActive
                ? "Send a message to start"
                : "Select a session to start"}
            </p>
          </div>
        ) : (
          <>
            {/* Render system, tool_use, and tool_result messages from stream that aren't in main history yet */}
            {streamEvents
              .filter((e) =>
                ["system", "tool_result", "file_transfer"].includes(e.type)
              )
              .map((event, index) => renderStreamEvent(event, index))}

            {[...messages]
              .sort(
                (a, b) =>
                  new Date(a.created_at).getTime() -
                  new Date(b.created_at).getTime()
              )
              .map((message) => (
                <div
                  key={message.id}
                  className={cn(
                    "flex gap-3 text-sm",
                    message.role === "USER" ? "flex-row-reverse" : ""
                  )}
                >
                  <div
                    className={cn(
                      "h-8 w-8 rounded-full flex items-center justify-center shrink-0",
                      message.role === "USER"
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground"
                    )}
                  >
                    {message.role === "USER" ? (
                      <User className="h-4 w-4" />
                    ) : (
                      <Bot className="h-4 w-4" />
                    )}
                  </div>

                  <div
                    className={cn(
                      "flex flex-col gap-1 max-w-[85%] min-w-0",
                      message.role === "USER" ? "items-end" : "items-start"
                    )}
                  >
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span>
                        {message.role === "USER" ? "You" : "Assistant"}
                      </span>
                      <span>{formatTime(message.created_at)}</span>
                    </div>
                    <div
                      className={cn(
                        "rounded-lg p-3 leading-relaxed shadow-sm w-full",
                        message.role === "USER"
                          ? "bg-primary text-primary-foreground whitespace-pre-wrap"
                          : "bg-card border text-card-foreground"
                      )}
                    >
                      {renderMessage(message)}
                    </div>
                  </div>
                </div>
              ))}

            {/* Render streaming message with parts */}
            {streamingMessage && (
              <div className="flex gap-3 text-sm">
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <Bot className="h-4 w-4 text-primary" />
                </div>
                <div className="flex-1 space-y-2 min-w-0">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="font-semibold">Assistant</span>
                    <span className="flex items-center gap-1">
                      {streamingMessage.isStreaming && (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      )}
                      just now
                    </span>
                  </div>
                  {/* Render each part of the streaming message */}
                  {streamingMessage.parts &&
                    renderMessageParts(streamingMessage.parts)}
                </div>
              </div>
            )}

            {/* System messages now rendered at the top of the chat */}

            {isTyping && (
              <div className="flex gap-3 text-sm">
                <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                  <Bot className="h-4 w-4 text-primary" />
                </div>
                <div className="bg-muted px-4 py-2 rounded-full inline-flex items-center gap-1">
                  <span className="w-1.5 h-1.5 bg-primary/50 rounded-full animate-bounce [animation-delay:-0.3s]"></span>
                  <span className="w-1.5 h-1.5 bg-primary/50 rounded-full animate-bounce [animation-delay:-0.15s]"></span>
                  <span className="w-1.5 h-1.5 bg-primary/50 rounded-full animate-bounce"></span>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} className="h-px" />
          </>
        )}
      </div>

      <form
        className="p-4 border-t border-border bg-card/50 backdrop-blur space-y-3"
        onSubmit={handleSubmit}
      >
        {/* Message Queue UI */}
        {queue.length > 0 && (
          <div className="space-y-2 mb-2">
            <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-2">
              <Clock className="w-3 h-3" />
              Message Queue ({queue.length})
            </div>
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {queue.map((msg, idx) => (
                <div
                  key={idx}
                  className="flex items-center gap-2 bg-muted/40 p-2 rounded-md border border-border/50 group"
                >
                  <div className="flex-1 text-sm truncate font-medium">
                    {msg}
                  </div>
                  <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-blue-500 hover:text-blue-600 hover:bg-blue-500/10"
                      onClick={() => handleEditQueueItem(idx)}
                      title="Edit (Moves to input)"
                    >
                      <Wrench className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-green-500 hover:text-green-600 hover:bg-green-500/10"
                      disabled={!canSendMessage}
                      onClick={() => sendFromQueue(idx)}
                      title={canSendMessage ? "Send Now" : "Wait for agent..."}
                    >
                      <Send className="h-3 w-3" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 text-red-500 hover:text-red-600 hover:bg-red-500/10"
                      onClick={() => removeFromQueue(idx)}
                      title="Remove"
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex gap-2 items-center">
          <input
            type="file"
            ref={fileInputRef}
            className="hidden"
            onChange={handleFileChange}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={handleFileSelect}
            disabled={!canSendMessage || isUploading}
            title="Upload file"
            className="shrink-0 text-muted-foreground hover:text-foreground"
          >
            {isUploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Paperclip className="h-4 w-4" />
            )}
          </Button>
          <Input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={getPlaceholder()}
            disabled={
              sessionConcluded || sessionStatus === "ERROR" || !agentReady
            }
            className="flex-1 bg-muted/50 border-muted-foreground/20 focus-visible:ring-primary/50"
          />
          <Button
            type="submit"
            disabled={!input.trim() || sessionStatus === "ERROR" || !agentReady}
            size="icon"
            variant={canSendMessage ? "default" : "secondary"}
            className="shrink-0 transition-colors"
            title={canSendMessage ? "Send Message" : "Add to Queue"}
          >
            {canSendMessage ? (
              <Send className="h-4 w-4" />
            ) : (
              <Clock className="h-4 w-4" />
            )}
          </Button>
        </div>
      </form>
    </div>
  );
}
