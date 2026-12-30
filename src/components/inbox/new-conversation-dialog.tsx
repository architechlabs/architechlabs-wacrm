'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Loader2, Phone, Search, Send, UserRoundPlus, Zap } from 'lucide-react';
import { useTranslations } from 'next-intl';

import {
  TemplatePicker,
  type TemplateSendOptions,
  type TemplateSendValues,
} from './template-picker';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { createClient } from '@/lib/supabase/client';
import { useWhatsAppNumber } from '@/hooks/use-whatsapp-number';
import { usePermission } from '@/hooks/use-permission';
import { useVoiceCallContext } from '@/contexts/voice-call-context';
import { cn } from '@/lib/utils';
import {
  isPhonePlaceholderName,
  matchContactByPhone,
} from '@/lib/contacts/dedupe';
import {
  composePhoneWithCountryCode,
  formatDisplayPhone,
  isValidE164,
  sanitizePhoneForMeta,
} from '@/lib/whatsapp/phone-utils';
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_ISO,
  dialCodeForIso,
} from '@/lib/whatsapp/country-codes';
import {
  RECIPIENT_RETRY_ACKNOWLEDGEMENT_CODE,
  RecipientRetryAcknowledgementRequiredError,
} from '@/lib/whatsapp/delivery-errors';
import type { Contact, MessageTemplate } from '@/types';

type TargetMode = 'existing' | 'new';

interface TargetSelection {
  contactId?: string;
  name?: string;
  phone?: string;
}

interface NewConversationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConversationReady: (conversationId: string) => void | Promise<void>;
}

export function NewConversationDialog({
  open,
  onOpenChange,
  onConversationReady,
}: NewConversationDialogProps) {
  const t = useTranslations('Inbox.newConversation');
  const { selectedId: whatsappConfigId, numbers } = useWhatsAppNumber();
  const canMakeCalls = usePermission('calls.make');
  const { activeCall, startCall } = useVoiceCallContext();
  // Initiation sends on the currently selected line (falling back to the
  // account's default line if none is selected) — filter templates to that
  // line's WABA so the picker only offers templates it can actually send.
  const activeLineWabaId = useMemo(
    () =>
      numbers.find((n) => n.id === whatsappConfigId)?.waba_id ??
      numbers.find((n) => n.is_default)?.waba_id ??
      null,
    [numbers, whatsappConfigId],
  );
  const [mode, setMode] = useState<TargetMode>('existing');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contactsLoading, setContactsLoading] = useState(true);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedContactId, setSelectedContactId] = useState<string | null>(
    null
  );
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [countryIso, setCountryIso] = useState(DEFAULT_COUNTRY_ISO);
  const [targetError, setTargetError] = useState<string | null>(null);
  const [target, setTarget] = useState<TargetSelection | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [directSendOpen, setDirectSendOpen] = useState(false);
  const [directSendText, setDirectSendText] = useState('');
  const [directSendTemplateName, setDirectSendTemplateName] = useState('');
  const [directSendError, setDirectSendError] = useState<string | null>(null);
  const [directSendSubmitting, setDirectSendSubmitting] = useState(false);
  const [callStarting, setCallStarting] = useState(false);
  const clientRequestIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    void (async () => {
      const supabase = createClient();
      // Scope the picker to the selected line: contacts are per line
      // (migration 047), and picking another line's contact here would
      // create a conversation for that foreign contact on this line.
      let contactsQuery = supabase
        .from('contacts')
        .select('id, user_id, account_id, phone, name, created_at, updated_at')
        .order('name', { ascending: true });
      if (whatsappConfigId) {
        contactsQuery = contactsQuery.eq('whatsapp_config_id', whatsappConfigId);
      }
      const { data, error } = await contactsQuery;
      if (cancelled) return;
      if (error) {
        setContacts([]);
        setContactsError(t('contactsLoadFailed'));
      } else {
        setContacts((data as Contact[]) ?? []);
      }
      setContactsLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [open, t, whatsappConfigId]);

  const filteredContacts = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return contacts;
    return contacts.filter((contact) =>
      [contact.name, contact.phone].some((value) =>
        value?.toLowerCase().includes(query)
      )
    );
  }, [contacts, search]);

  const normalizedPhone = composePhoneWithCountryCode(
    phone,
    dialCodeForIso(countryIso)
  );
  const syncedContact = useMemo(() => {
    if (mode !== 'new' || !isValidE164(normalizedPhone)) return null;
    const contact = matchContactByPhone(contacts, normalizedPhone);
    if (!contact) return null;
    const syncedName = contact.name?.trim() ?? '';
    if (
      !syncedName ||
      isPhonePlaceholderName(syncedName, contact.phone) ||
      isPhonePlaceholderName(syncedName, normalizedPhone)
    ) {
      return null;
    }
    return { contact, name: syncedName };
  }, [contacts, mode, normalizedPhone]);
  const validNewTarget = isValidE164(normalizedPhone);
  const canContinue =
    mode === 'existing' ? selectedContactId !== null : validNewTarget;
  const callInProgress = Boolean(
    activeCall &&
      activeCall.state !== 'ended' &&
      activeCall.state !== 'rejected' &&
      activeCall.state !== 'cancelled'
  );

  function reset() {
    setMode('existing');
    setSearch('');
    setSelectedContactId(null);
    setName('');
    setPhone('');
    setCountryIso(DEFAULT_COUNTRY_ISO);
    setTargetError(null);
    setTarget(null);
    setDirectSendText('');
    setDirectSendTemplateName('');
    setDirectSendError(null);
    setDirectSendSubmitting(false);
    setContactsLoading(true);
    setContactsError(null);
    clientRequestIdRef.current = null;
  }

  function handleOpenChange(next: boolean) {
    if (!next) reset();
    onOpenChange(next);
  }

  function resolveSelectedTarget(): TargetSelection | null {
    setTargetError(null);
    if (mode === 'existing') {
      if (!selectedContactId) {
        setTargetError(t('selectContactError'));
        return null;
      }
      return { contactId: selectedContactId };
    }
    if (!isValidE164(normalizedPhone)) {
      setTargetError(t('invalidPhone'));
      return null;
    }
    if (syncedContact) {
      return { contactId: syncedContact.contact.id };
    }
    return { name: name.trim() || undefined, phone: `+${normalizedPhone}` };
  }

  function continueToTemplate() {
    const resolvedTarget = resolveSelectedTarget();
    if (!resolvedTarget) return;
    setTarget(resolvedTarget);
    clientRequestIdRef.current = crypto.randomUUID();
    onOpenChange(false);
    setTemplateOpen(true);
  }

  function continueToDirectSend() {
    const resolvedTarget = resolveSelectedTarget();
    if (!resolvedTarget) return;
    setTarget(resolvedTarget);
    setDirectSendError(null);
    clientRequestIdRef.current = crypto.randomUUID();
    onOpenChange(false);
    setDirectSendOpen(true);
  }

  async function callNow() {
    if (callStarting) return;
    const resolvedTarget = resolveSelectedTarget();
    if (!resolvedTarget) return;

    let contactPhone: string;
    let contactName: string | undefined;
    let contactId: string | undefined;
    if (resolvedTarget.contactId) {
      const contact = contacts.find(
        (item) => item.id === resolvedTarget.contactId
      );
      if (!contact) {
        setTargetError(t('selectContactError'));
        return;
      }
      contactPhone = contact.phone;
      contactName = contact.name || undefined;
      contactId = contact.id;
    } else if (resolvedTarget.phone) {
      contactPhone = resolvedTarget.phone;
      contactName = resolvedTarget.name;
    } else {
      return;
    }

    setCallStarting(true);
    try {
      // startCall runs before any await so prepare() creates the
      // AudioContext inside the click gesture (Chrome autoplay policy).
      const started = startCall({
        conversationId: null,
        phone: contactPhone,
        name: contactName,
        contactId,
        whatsappConfigId: whatsappConfigId ?? undefined,
        contactName: contactName?.trim() || contactPhone,
        toNumber: contactPhone,
      });
      const conversationId = await started;
      if (!conversationId) return;
      handleOpenChange(false);
      await onConversationReady(conversationId);
    } finally {
      setCallStarting(false);
    }
  }

  async function sendDirectUtility() {
    if (!target || !clientRequestIdRef.current) {
      setDirectSendError(t('targetMissing'));
      return;
    }
    const trimmedText = directSendText.trim();
    if (!trimmedText) {
      setDirectSendError(t('directSendMessageRequired'));
      return;
    }
    const trimmedTemplateName = directSendTemplateName.trim();
    if (trimmedTemplateName && !/^[a-z0-9_]+$/.test(trimmedTemplateName)) {
      setDirectSendError(t('directSendTemplateNameInvalid'));
      return;
    }

    setDirectSendError(null);
    setDirectSendSubmitting(true);
    try {
      let response: Response;
      try {
        response = await fetch('/api/whatsapp/conversations/initiate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contact_id: target.contactId,
            name: target.name,
            phone: target.phone,
            whatsapp_config_id: whatsappConfigId ?? undefined,
            content_text: trimmedText,
            direct_send_category: 'utility',
            direct_send_template_name: trimmedTemplateName || undefined,
            client_request_id: clientRequestIdRef.current,
          }),
        });
      } catch {
        setDirectSendError(t('networkError'));
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        conversation_id?: string;
      };
      if (!response.ok || !payload.conversation_id) {
        setDirectSendError(payload.error || t('sendFailed'));
        return;
      }

      setDirectSendOpen(false);
      await onConversationReady(payload.conversation_id);
      reset();
    } finally {
      setDirectSendSubmitting(false);
    }
  }

  async function sendTemplate(
    template: MessageTemplate,
    values: TemplateSendValues,
    options: TemplateSendOptions
  ) {
    if (!target || !clientRequestIdRef.current) {
      throw new Error(t('targetMissing'));
    }

    let response: Response;
    try {
      response = await fetch('/api/whatsapp/conversations/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contact_id: target.contactId,
          name: target.name,
          phone: target.phone,
          whatsapp_config_id: whatsappConfigId ?? undefined,
          template_id: template.id,
          client_request_id: clientRequestIdRef.current,
          acknowledge_recipient_restriction:
            options.acknowledgeRecipientRestriction,
          template_message_params: {
            body: values.body,
            headerText: values.headerText,
            buttonParams: values.buttonParams,
          },
        }),
      });
    } catch {
      // Keep the same request UUID. A retry after an ambiguous network failure
      // must resolve the original reservation instead of sending again.
      throw new Error(t('networkError'));
    }

    const payload = (await response.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
      conversation_id?: string;
    };
    if (!response.ok || !payload.conversation_id) {
      if (payload.code === RECIPIENT_RETRY_ACKNOWLEDGEMENT_CODE) {
        throw new RecipientRetryAcknowledgementRequiredError(payload.error);
      }
      throw new Error(payload.error || t('sendFailed'));
    }

    await onConversationReady(payload.conversation_id);
    reset();
  }

  return (
    <>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="border-border bg-popover sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-popover-foreground flex items-center gap-2">
              <UserRoundPlus className="text-primary h-4 w-4" />
              {t('title')}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {t('description')}
            </DialogDescription>
          </DialogHeader>

          <div className="border-border bg-background/50 grid grid-cols-2 rounded-md border p-1">
            {(['existing', 'new'] as const).map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => {
                  setMode(value);
                  setTargetError(null);
                }}
                className={cn(
                  'rounded px-3 py-2 text-xs font-medium transition-colors',
                  mode === value
                    ? 'border-primary/30 bg-primary/10 text-primary border'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {value === 'existing' ? t('existingContact') : t('newContact')}
              </button>
            ))}
          </div>

          {mode === 'existing' ? (
            <div className="space-y-3">
              <div className="relative">
                <Search className="text-muted-foreground absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
                <Input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t('searchContacts')}
                  className="border-border bg-muted pl-9"
                />
              </div>
              <div className="border-border bg-background/40 max-h-64 overflow-y-auto rounded-md border">
                {contactsLoading ? (
                  <div className="flex justify-center py-8">
                    <Loader2 className="text-primary h-5 w-5 animate-spin" />
                  </div>
                ) : contactsError ? (
                  <p className="p-4 text-center text-sm text-red-400">
                    {contactsError}
                  </p>
                ) : filteredContacts.length === 0 ? (
                  <p className="text-muted-foreground p-4 text-center text-sm">
                    {t('noContacts')}
                  </p>
                ) : (
                  filteredContacts.map((contact) => (
                    <button
                      key={contact.id}
                      type="button"
                      onClick={() => setSelectedContactId(contact.id)}
                      className={cn(
                        'border-border hover:bg-muted/60 flex w-full items-center gap-3 border-b px-3 py-2.5 text-left last:border-b-0',
                        selectedContactId === contact.id && 'bg-primary/10'
                      )}
                    >
                      <span className="bg-muted text-foreground flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                        {(contact.name || contact.phone)
                          .charAt(0)
                          .toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="text-foreground block truncate text-sm font-medium">
                          {contact.name || contact.phone}
                        </span>
                        <span className="text-muted-foreground block truncate text-xs">
                          {contact.phone}
                        </span>
                      </span>
                      {selectedContactId === contact.id && (
                        <Check className="text-primary h-4 w-4" />
                      )}
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="new-contact-phone">{t('whatsappNumber')}</Label>
                <div className="flex gap-2">
                  <Select
                    value={countryIso}
                    onValueChange={(value) => {
                      if (value) setCountryIso(String(value));
                    }}
                  >
                    <SelectTrigger
                      aria-label={t('countryCode')}
                      className="border-border bg-muted w-[132px] shrink-0"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="z-[100] max-h-72 min-w-[15rem] border-border bg-popover">
                      {COUNTRY_CODES.map((country) => (
                        <SelectItem key={country.iso} value={country.iso}>
                          +{country.dial} {country.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    id="new-contact-phone"
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                    inputMode="tel"
                    maxLength={40}
                    placeholder={t('phonePlaceholder')}
                    className="border-border bg-muted min-w-0 flex-1"
                  />
                </div>
                <p className="text-muted-foreground text-xs">
                  {t('phoneHint')}
                </p>
                {normalizedPhone &&
                  normalizedPhone !== sanitizePhoneForMeta(phone) &&
                  isValidE164(normalizedPhone) && (
                    <p className="text-primary text-xs">
                      {formatDisplayPhone(normalizedPhone)}
                    </p>
                  )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-contact-name">{t('customerName')}</Label>
                <Input
                  id="new-contact-name"
                  value={syncedContact?.name ?? name}
                  onChange={(event) => setName(event.target.value)}
                  readOnly={Boolean(syncedContact)}
                  maxLength={200}
                  placeholder={t('namePlaceholder')}
                  className={cn(
                    'border-border bg-muted',
                    syncedContact && 'border-primary/40 bg-primary/5'
                  )}
                />
                {syncedContact ? (
                  <p className="flex items-center gap-1.5 text-xs text-emerald-400">
                    <Check className="h-3.5 w-3.5" />
                    {t('syncedContactFound')}
                  </p>
                ) : contactsLoading && validNewTarget ? (
                  <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    {t('checkingSyncedContacts')}
                  </p>
                ) : (
                  <p className="text-muted-foreground text-xs">
                    {t('nameSyncHint')}
                  </p>
                )}
              </div>
            </div>
          )}

          {targetError && (
            <p role="alert" className="text-sm text-red-400">
              {targetError}
            </p>
          )}

          <DialogFooter className="gap-2 sm:gap-2">
            <Button variant="outline" onClick={() => handleOpenChange(false)}>
              {t('cancel')}
            </Button>
            {canMakeCalls && (
              <Button
                variant="secondary"
                disabled={!canContinue || callStarting || callInProgress}
                onClick={() => void callNow()}
              >
                {callStarting ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Phone className="mr-1.5 h-4 w-4" />
                )}
                {t('call')}
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={!canContinue}
              onClick={continueToDirectSend}
            >
              <Zap className="mr-1.5 h-4 w-4" />
              {t('directSend')}
            </Button>
            <Button disabled={!canContinue} onClick={continueToTemplate}>
              {t('chooseTemplate')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={directSendOpen}
        onOpenChange={(next) => {
          setDirectSendOpen(next);
          if (!next && clientRequestIdRef.current) reset();
        }}
      >
        <DialogContent className="border-border bg-popover sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-popover-foreground flex items-center gap-2">
              <Zap className="text-primary h-4 w-4" />
              {t('directSendTitle')}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground">
              {t('directSendDescription')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="direct-send-message">
                {t('directSendMessageLabel')}
              </Label>
              <textarea
                id="direct-send-message"
                value={directSendText}
                onChange={(event) => setDirectSendText(event.target.value)}
                rows={4}
                placeholder={t('directSendMessagePlaceholder')}
                className="border-border bg-muted text-foreground placeholder-muted-foreground focus:border-primary/50 w-full resize-none rounded-md border px-3 py-2 text-sm outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="direct-send-template-name">
                {t('directSendTemplateNameLabel')}
              </Label>
              <Input
                id="direct-send-template-name"
                value={directSendTemplateName}
                onChange={(event) =>
                  setDirectSendTemplateName(event.target.value)
                }
                maxLength={512}
                placeholder="order_shipped_update"
                className="border-border bg-muted"
              />
              <p className="text-muted-foreground text-xs">
                {t('directSendTemplateNameHint')}
              </p>
            </div>

            {directSendError && (
              <p role="alert" className="text-sm text-red-400">
                {directSendError}
              </p>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              disabled={directSendSubmitting}
              onClick={() => {
                setDirectSendOpen(false);
                reset();
              }}
            >
              {t('cancel')}
            </Button>
            <Button
              disabled={!directSendText.trim() || directSendSubmitting}
              onClick={sendDirectUtility}
            >
              {directSendSubmitting ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Send className="mr-1.5 h-4 w-4" />
              )}
              {t('directSendSubmit')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TemplatePicker
        open={templateOpen}
        wabaId={activeLineWabaId}
        showMarketingDeliveryNotice
        onOpenChange={(next) => {
          setTemplateOpen(next);
          if (!next && clientRequestIdRef.current) reset();
        }}
        onSelect={sendTemplate}
      />
    </>
  );
}
