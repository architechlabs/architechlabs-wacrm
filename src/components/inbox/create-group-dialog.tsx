"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { Check, Copy, Loader2, Users } from "lucide-react";
import type { WhatsAppGroup, WhatsAppGroupJoinApprovalMode } from "@/types";

interface CreateGroupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  whatsappConfigId?: string | null;
  onCreated?: (result: { group: WhatsAppGroup; conversationId: string }) => void;
}

export function CreateGroupDialog({
  open,
  onOpenChange,
  whatsappConfigId,
  onCreated,
}: CreateGroupDialogProps) {
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [joinApprovalMode, setJoinApprovalMode] =
    useState<WhatsAppGroupJoinApprovalMode>("auto_approve");
  const [submitting, setSubmitting] = useState(false);
  const [createdResult, setCreatedResult] = useState<{
    group: WhatsAppGroup;
    conversationId: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const resetForm = () => {
    setSubject("");
    setDescription("");
    setJoinApprovalMode("auto_approve");
    setCreatedResult(null);
    setCopied(false);
  };

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen) resetForm();
    onOpenChange(nextOpen);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = subject.trim();
    if (!trimmed) {
      toast.error("Group subject is required");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/whatsapp/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subject: trimmed,
          description: description.trim() || undefined,
          join_approval_mode: joinApprovalMode,
          whatsapp_config_id: whatsappConfigId || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to create WhatsApp group");
        return;
      }

      const result = {
        group: data.group as WhatsAppGroup,
        conversationId: data.conversation_id as string,
      };
      setCreatedResult(result);
      toast.success("WhatsApp group created");
      onCreated?.(result);
    } catch {
      toast.error("Failed to create WhatsApp group");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyInvite = async () => {
    const link = createdResult?.group.invite_link;
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success("Invite link copied");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy invite link");
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-4 w-4" />
            {createdResult ? "Group Created" : "New WhatsApp Group"}
          </DialogTitle>
          <DialogDescription>
            {createdResult
              ? "Share the invite link with WhatsApp users so they can join this group."
              : "Create a WhatsApp Cloud API group (up to 8 participants). Participants join via invite link."}
          </DialogDescription>
        </DialogHeader>

        {createdResult ? (
          <div className="space-y-4 py-2">
            <div className="rounded-md border p-3 text-sm">
              <div className="font-medium">{createdResult.group.subject}</div>
              {createdResult.group.description && (
                <div className="mt-1 text-xs text-muted-foreground">
                  {createdResult.group.description}
                </div>
              )}
            </div>

            {createdResult.group.invite_link ? (
              <div className="space-y-1.5">
                <Label>Invite Link</Label>
                <div className="flex gap-2">
                  <Input
                    readOnly
                    value={createdResult.group.invite_link}
                    className="text-xs font-mono"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={handleCopyInvite}
                    title="Copy invite link"
                  >
                    {copied ? (
                      <Check className="h-4 w-4 text-emerald-600" />
                    ) : (
                      <Copy className="h-4 w-4" />
                    )}
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Invite link is being generated by Meta and will appear in Group Info shortly.
              </p>
            )}

            <DialogFooter>
              <Button type="button" onClick={() => handleClose(false)}>
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="wa-group-subject">Subject</Label>
              <Input
                id="wa-group-subject"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="e.g. VIP Client Support"
                maxLength={128}
                required
              />
              <p className="text-[11px] text-muted-foreground">
                {subject.length}/128 characters
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="wa-group-description">Description (optional)</Label>
              <Textarea
                id="wa-group-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What is this group for?"
                rows={3}
              />
            </div>

            <div className="space-y-1.5">
              <Label>Join Approval</Label>
              <Select
                value={joinApprovalMode}
                onValueChange={(v) =>
                  setJoinApprovalMode(v as WhatsAppGroupJoinApprovalMode)
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto_approve">
                    Auto-approve anyone with invite link
                  </SelectItem>
                  <SelectItem value="approval_required">
                    Require admin approval to join
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleClose(false)}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting || !subject.trim()}>
                {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Create Group
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
