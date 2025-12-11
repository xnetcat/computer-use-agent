import { useEffect, useState } from "react";
import { api, TimelineEvent } from "@/api/client";
import {
  Camera,
  Zap,
  LayoutTemplate,
  FileText,
  Clock,
  Loader2,
  X,
  Maximize2,
} from "lucide-react";
import { cn } from "@/lib/utils";

const API_URL = import.meta.env.VITE_API_URL || "";

// Resolve screenshot URL - backend returns pre-signed URLs with expiry and signature
function resolveScreenshotUrl(path: string): string {
  if (path.startsWith("http") || path.startsWith("data:")) {
    return path;
  }
  // Backend's get_timeline already returns paths with expires and sig params
  return `${API_URL}${path}`;
}

interface TimelineProps {
  sessionId: string;
}

export function Timeline({ sessionId }: TimelineProps) {
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [isExpanded, setIsExpanded] = useState(false);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);

  useEffect(() => {
    loadTimeline();
    const interval = setInterval(loadTimeline, 5000); // Poll every 5s
    return () => clearInterval(interval);
  }, [sessionId]);

  const loadTimeline = async () => {
    try {
      const data = await api.getTimeline(sessionId);
      setEvents(data);
      setLoading(false);
    } catch (e) {
      console.error("Failed to load timeline", e);
      setLoading(false);
    }
  };

  const formatTime = (timestamp: string) => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  };

  const getEventIcon = (type: string) => {
    switch (type) {
      case "screenshot":
        return <Camera className="h-4 w-4 text-blue-500" />;
      case "action":
        return <Zap className="h-4 w-4 text-yellow-500" />;
      case "state":
        return <LayoutTemplate className="h-4 w-4 text-purple-500" />;
      default:
        return <FileText className="h-4 w-4 text-muted-foreground" />;
    }
  };

  return (
    <>
      <div
        className={cn(
          "w-full bg-background/95 backdrop-blur-md border-t shadow-sm z-40 flex flex-col transition-all duration-300 ease-in-out font-sans shrink-0",
          isExpanded ? "h-48" : "h-9 hover:h-10"
        )}
      >
        <div
          className="flex items-center justify-between px-4 h-9 cursor-pointer hover:bg-muted/50 transition-colors"
          onClick={() => setIsExpanded(!isExpanded)}
        >
          <div className="flex items-center gap-3">
            <Clock className="h-3.5 w-3.5 text-muted-foreground" />
            <h3 className="text-xs font-semibold">Session Timeline</h3>
            <span className="bg-primary/10 text-primary px-1.5 py-0.5 rounded-full text-[10px] font-mono">
              {events.length} events
            </span>
          </div>
          <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-medium flex items-center gap-1">
            {isExpanded ? "Collapse" : "Expand"}
          </span>
        </div>

        {isExpanded && (
          <div className="flex-1 overflow-x-auto overflow-y-hidden p-3 flex gap-4 w-full items-center">
            {loading && events.length === 0 ? (
              <div className="flex flex-col items-center justify-center w-full h-full text-muted-foreground gap-2">
                <Loader2 className="h-5 w-5 animate-spin" />
                <span className="text-xs">Loading...</span>
              </div>
            ) : events.length === 0 ? (
              <div className="flex flex-col items-center justify-center w-full h-full text-muted-foreground gap-2 opacity-50">
                <FileText className="h-5 w-5" />
                <span className="text-xs">No events</span>
              </div>
            ) : (
              events.map((event) => (
                <div
                  key={event.id}
                  className="flex-shrink-0 w-48 flex flex-col gap-2 p-2 rounded-lg border bg-card hover:bg-accent/50 transition-colors shadow-sm relative group"
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-2">
                      {getEventIcon(event.type)}
                      <span className="text-[10px] text-muted-foreground font-mono">
                        {formatTime(event.timestamp)}
                      </span>
                    </div>
                  </div>

                  {event.type === "screenshot" &&
                  event.data &&
                  typeof event.data === "object" &&
                  "screenshot_path" in event.data ? (
                    <div
                      className="rounded overflow-hidden border bg-black aspect-video relative group/img cursor-pointer"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedImage(
                          resolveScreenshotUrl(
                            event.data.screenshot_path as string
                          )
                        );
                      }}
                    >
                      <img
                        src={resolveScreenshotUrl(
                          event.data.screenshot_path as string
                        )}
                        alt="Screenshot"
                        className="w-full h-full object-cover transition-transform group-hover/img:scale-105"
                        loading="lazy"
                      />
                      <div className="absolute inset-0 bg-black/50 opacity-0 group-hover/img:opacity-100 transition-opacity flex items-center justify-center">
                        <Maximize2 className="h-5 w-5 text-white drop-shadow-md" />
                      </div>
                    </div>
                  ) : (
                    <div className="text-[10px] font-mono text-muted-foreground bg-muted p-1.5 rounded overflow-hidden h-20 whitespace-pre-wrap">
                      {JSON.stringify(event.data, null, 2)}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Image Preview Modal */}
      {selectedImage && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200"
          onClick={() => setSelectedImage(null)}
        >
          <div
            className="relative max-w-5xl w-full max-h-[90vh] flex flex-col items-center"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setSelectedImage(null)}
              className="absolute -top-10 right-0 p-2 text-white/70 hover:text-white transition-colors"
            >
              <X className="h-6 w-6" />
            </button>
            <img
              src={selectedImage}
              alt="Preview"
              className="max-w-full max-h-[85vh] rounded-lg shadow-2xl border border-white/10 bg-black"
            />
          </div>
        </div>
      )}
    </>
  );
}
