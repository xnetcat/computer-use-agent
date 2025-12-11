import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import {
  Loader2,
  Save,
  Monitor,
  Play,
  CheckCircle2,
  AlertCircle,
} from "lucide-react";

interface Settings {
  theme: "light" | "dark" | "system";
  default_keep_alive: boolean;
  timeout_minutes: number;
}

export function SettingsPage() {
  const [settings, setSettings] = useState<Settings>({
    theme: "system",
    default_keep_alive: true,
    timeout_minutes: 10,
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    fetchSettings();
  }, []);

  const fetchSettings = async () => {
    try {
      const token = localStorage.getItem("token");
      const response = await fetch("http://localhost:8000/api/settings", {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (response.ok) {
        const data = await response.json();
        setSettings(data);
        applyTheme(data.theme);
      }
    } catch (error) {
      console.error("Failed to fetch settings:", error);
    } finally {
      setLoading(false);
    }
  };

  const applyTheme = (theme: string) => {
    const root = window.document.documentElement;
    root.classList.remove("light", "dark");

    if (theme === "system") {
      const systemTheme = window.matchMedia("(prefers-color-scheme: dark)")
        .matches
        ? "dark"
        : "light";
      root.classList.add(systemTheme);
    } else {
      root.classList.add(theme);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const token = localStorage.getItem("token");
      const response = await fetch("http://localhost:8000/api/settings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(settings),
      });

      if (response.ok) {
        const data = await response.json();
        setSettings(data);
        applyTheme(data.theme);
        setMessage({ type: "success", text: "Settings saved successfully" });
        setTimeout(() => setMessage(null), 3000);
      } else {
        setMessage({ type: "error", text: "Failed to save settings" });
      }
    } catch (error) {
      console.error("Error saving settings:", error);
      setMessage({ type: "error", text: "An error occurred while saving" });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="container max-w-4xl py-6 lg:py-10 space-y-8 animate-in fade-in duration-500">
      <div className="space-y-0.5">
        <h2 className="text-3xl font-bold tracking-tight">Settings</h2>
        <p className="text-muted-foreground text-lg">
          Manage your interface preferences and session defaults.
        </p>
      </div>
      <Separator className="my-6" />

      <div className="grid gap-10">
        {/* Appearance Section */}
        <section className="space-y-4">
          <div className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Monitor className="h-5 w-5 text-primary" />
            <h3>Appearance</h3>
          </div>
          <Card className="border-muted/40 shadow-sm">
            <CardHeader>
              <CardTitle>Theme Preference</CardTitle>
              <CardDescription>
                Select the color theme for the application interface.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid gap-2 w-full max-w-xs">
                <Label htmlFor="theme">Theme</Label>
                <Select
                  value={settings.theme}
                  onValueChange={(value: "light" | "dark" | "system") =>
                    setSettings({ ...settings, theme: value })
                  }
                >
                  <SelectTrigger id="theme">
                    <SelectValue placeholder="Select theme" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="light">Light</SelectItem>
                    <SelectItem value="dark">Dark</SelectItem>
                    <SelectItem value="system">System</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>
        </section>

        {/* Sessions Section */}
        <section className="space-y-4">
          <div className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <Play className="h-5 w-5 text-primary" />
            <h3>Session Behavior</h3>
          </div>
          <Card className="border-muted/40 shadow-sm">
            <CardHeader>
              <CardTitle>Defaults</CardTitle>
              <CardDescription>
                Configure how your computer use sessions are managed.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="flex items-center justify-between space-x-4 rounded-lg border p-4 shadow-sm bg-card/50">
                <div className="space-y-0.5">
                  <Label htmlFor="keepAlive" className="text-base font-medium">
                    Run Forever by Default
                  </Label>
                  <p className="text-sm text-muted-foreground">
                    If enabled, new sessions will stay active indefinitely until
                    manually stopped.
                  </p>
                </div>
                <Switch
                  id="keepAlive"
                  checked={settings.default_keep_alive}
                  onCheckedChange={(checked) =>
                    setSettings({ ...settings, default_keep_alive: checked })
                  }
                />
              </div>

              {!settings.default_keep_alive && (
                <div className="grid gap-2 max-w-xs animate-in slide-in-from-top-2 duration-200">
                  <Label htmlFor="timeout">Idle Timeout (minutes)</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="timeout"
                      type="number"
                      min={1}
                      max={60}
                      value={settings.timeout_minutes}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          timeout_minutes: parseInt(e.target.value) || 10,
                        })
                      }
                    />
                    <span className="text-sm text-muted-foreground">mins</span>
                  </div>
                  <p className="text-[0.8rem] text-muted-foreground">
                    Sessions will auto-conclude after this duration of
                    inactivity.
                  </p>
                </div>
              )}
            </CardContent>
          </Card>
        </section>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-4 pt-4">
          {message && (
            <div
              className={`flex items-center gap-2 text-sm font-medium ${
                message.type === "success"
                  ? "text-green-600"
                  : "text-destructive"
              }`}
            >
              {message.type === "success" ? (
                <CheckCircle2 className="h-4 w-4" />
              ) : (
                <AlertCircle className="h-4 w-4" />
              )}
              {message.text}
            </div>
          )}
          <Button onClick={handleSave} disabled={saving} size="lg">
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <Save className="mr-2 h-4 w-4" />
                Save Changes
              </>
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
