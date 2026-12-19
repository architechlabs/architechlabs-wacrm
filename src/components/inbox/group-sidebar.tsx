"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { toast } from "sonner";
import {
  Check,
  Copy,
  Link2,
  Loader2,
  RefreshCw,
  Trash2,
  UserMinus,
  Users,
  X,
} from "lucide-react";
import type {
  WhatsAppGroup,
  WhatsAppGroupJoinRequest,
  WhatsAppGroupParticipant,
} from "@/types";

interface GroupSidebarProps {
  group: WhatsAppGroup;
  onGroupUpdated?: (group: WhatsAppGroup) => void;
  onGroupDeleted?: (groupId: string) => void;
}

export function GroupSidebar({
  group,
  onGroupUpdated,
  onGroupDeleted,
}: GroupSidebarProps) {
  const [details, setDetails] = useState<WhatsAppGroup>(group);
  const [participants, setParticipants] = useState<WhatsAppGroupParticipant[]>([]);
  const [joinRequests, setJoinRequests] = useState<WhatsAppGroupJoinRequest[]>([]);
  const [loading, setLoading] = useState(false);

  const [subject, setSubject] = useState(group.subject);
  const [description, setDescription] = useState(group.description ?? "");
  const [saving, setSaving] = useState(false);
  const [resettingLink, setResettingLink] = useState(false);
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const loadGroupDetails = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/whatsapp/groups/${group.id}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.group) {
        setDetails(data.group);
        setSubject(data.group.subject ?? "");
        setDescription(data.group.description ?? "");
      }
      setParticipants(data.participants ?? []);
      setJoinRequests(data.join_requests ?? []);
    } finally {
      setLoading(false);
    }
  }, [group.id]);

  useEffect(() => {
    setDetails(group);
    setSubject(group.subject);
    setDescription(group.description ?? "");
    void loadGroupDetails();
  }, [group, loadGroupDetails]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!subject.trim()) {
      toast.error("Subject is required");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/whatsapp/groups/${group.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: subject.trim(),
          description: description.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to update group");
        return;
      }
      setDetails(data.group);
      onGroupUpdated?.(data.group);
      toast.success("Group settings updated");
    } finally {
      setSaving(false);
    }
  };

  const handleCopyInviteLink = async () => {
    let link = details.invite_link;
    if (!link) {
      const res = await fetch(`/api/whatsapp/groups/${group.id}/invite-link`);
      const data = await res.json();
      if (res.ok && data.invite_link) {
        link = data.invite_link;
        setDetails((prev) => ({ ...prev, invite_link: data.invite_link }));
      } else {
        toast.error(data.error || "Could not fetch invite link");
        return;
      }
    }
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success("Invite link copied");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy invite link");
    }
  };

  const handleResetInviteLink = async () => {
    setResettingLink(true);
    try {
      const res = await fetch(`/api/whatsapp/groups/${group.id}/invite-link`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to reset invite link");
        return;
      }
      const next = { ...details, invite_link: data.invite_link as string };
      setDetails(next);
      onGroupUpdated?.(next);
      toast.success("Invite link reset");
    } finally {
      setResettingLink(false);
    }
  };

  const handleRemoveParticipant = async (waId: string) => {
    const res = await fetch(`/api/whatsapp/groups/${group.id}/participants`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ participants: [waId] }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast.error(data.error || "Failed to remove participant");
      return;
    }
    setParticipants((prev) => prev.filter((p) => p.wa_id !== waId));
    toast.success("Participant removed");
  };

  const handleJoinRequest = async (
    requestId: string,
    action: "approve" | "reject"
  ) => {
    const res = await fetch(`/api/whatsapp/groups/${group.id}/join-requests`, {
      method: action === "approve" ? "POST" : "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ join_requests: [requestId] }),
    });
    const data = await res.json();
    if (!res.ok) {
      toast.error(data.error || `Failed to ${action} join request`);
      return;
    }
    setJoinRequests((prev) => prev.filter((r) => r.request_id !== requestId));
    toast.success(
      action === "approve" ? "Join request approved" : "Join request rejected"
    );
    if (action === "approve") {
      void loadGroupDetails();
    }
  };

  const handleDeleteGroup = async () => {
    if (!window.confirm(`Delete WhatsApp group "${details.subject}"? This cannot be undone.`)) {
      return;
    }
    setDeleting(true);
    try {
      const res = await fetch(`/api/whatsapp/groups/${group.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to delete group");
        return;
      }
      toast.success("Group deleted");
      onGroupDeleted?.(group.id);
    } finally {
      setDeleting(false);
    }
  };

  const isInactive = details.status !== "active";

  return (
    <div className="flex h-full w-80 shrink-0 flex-col border-l bg-background">
      <div className="flex items-center justify-between border-b px-4 py-3">
        <div className="flex items-center gap-2 min-w-0">
          <Users className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-semibold">Group Info</span>
        </div>
        <Badge
          variant={details.status === "active" ? "secondary" : "destructive"}
          className="capitalize"
        >
          {details.status}
        </Badge>
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-5 p-4">
          <form onSubmit={handleSaveSettings} className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="group-sidebar-subject" className="text-xs">
                Subject
              </Label>
              <Input
                id="group-sidebar-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                maxLength={128}
                disabled={isInactive || saving}
                className="h-8 text-sm"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-sidebar-description" className="text-xs">
                Description
              </Label>
              <Textarea
                id="group-sidebar-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                disabled={isInactive || saving}
                className="text-xs"
              />
            </div>
            <Button
              type="submit"
              size="sm"
              className="w-full"
              disabled={isInactive || saving || !subject.trim()}
            >
              {saving && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
              Save Changes
            </Button>
          </form>

          <Separator />

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-medium">
                <Link2 className="h-3.5 w-3.5" />
                Invite Link
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={handleResetInviteLink}
                disabled={isInactive || resettingLink}
              >
                <RefreshCw
                  className={`mr-1 h-3 w-3 ${resettingLink ? "animate-spin" : ""}`}
                />
                Reset
              </Button>
            </div>
            <div className="flex gap-1.5">
              <Input
                readOnly
                value={details.invite_link || "Click copy to fetch invite link"}
                className="h-8 text-xs font-mono"
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-8 w-8 shrink-0"
                onClick={handleCopyInviteLink}
                disabled={isInactive}
                title="Copy invite link"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </Button>
            </div>
          </div>

          <Separator />

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium">
                Participants ({participants.length || details.total_participant_count})
              </span>
              {loading && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
            </div>
            {participants.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No participants synced yet. Share the invite link to add members.
              </p>
            ) : (
              <div className="space-y-1.5">
                {participants.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-md border px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">
                        {p.display_name || p.wa_id}
                      </div>
                      {p.display_name && (
                        <div className="truncate text-[11px] text-muted-foreground">
                          {p.wa_id}
                        </div>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
                      onClick={() => handleRemoveParticipant(p.wa_id)}
                      disabled={isInactive}
                      title="Remove participant"
                    >
                      <UserMinus className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {joinRequests.length > 0 && (
            <>
              <Separator />
              <div className="space-y-2">
                <span className="text-xs font-medium">
                  Pending Join Requests ({joinRequests.length})
                </span>
                <div className="space-y-1.5">
                  {joinRequests.map((req) => (
                    <div
                      key={req.id}
                      className="flex items-center justify-between rounded-md border px-2.5 py-1.5 text-xs"
                    >
                      <span className="truncate">
                        {req.display_name || req.wa_id}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 text-emerald-600"
                          onClick={() => handleJoinRequest(req.request_id, "approve")}
                          title="Approve"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 text-destructive"
                          onClick={() => handleJoinRequest(req.request_id, "reject")}
                          title="Reject"
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          <Separator />

          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="w-full"
            onClick={handleDeleteGroup}
            disabled={isInactive || deleting}
          >
            {deleting ? (
              <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="mr-2 h-3.5 w-3.5" />
            )}
            Delete Group
          </Button>
        </div>
      </ScrollArea>
    </div>
  );
}
