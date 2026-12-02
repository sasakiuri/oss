import { resultNoticeChannels as channels } from '@/shared/ipc/contracts/resultNotice.schema';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  PublicResultNotice,
  RecordResultNotice,
  ResultNoticeRegisterDto,
  ResultNoticeRequest,
  ResultNoticeScope,
} from '@/shared/ipc/contracts/resultNotice.schema';
import { resultPublicationService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';
import { inputClass, stackedLabelClass } from '../shared/common/formClasses';

const outcomes = {
  REPLACEMENT_SENT: 'Replacement sent',
  RECIPIENT_NOTIFIED: 'Recipient notified',
  COPY_RECOVERED: 'Copy recovered',
  UNRECOVERABLE: 'Copy cannot be recovered',
};

function download(notice: PublicResultNotice) {
  const url = URL.createObjectURL(new Blob([notice.content], { type: 'text/plain;charset=utf-8' }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = `result-notice-v${notice.version}-${notice.publicationId}-${notice.channel.toLowerCase()}-${notice.officialPosting ? 'posting' : 'copy'}.txt`;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function ResultNoticePanel(scope: ResultNoticeScope) {
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = () => {
      if (details.current) details.current.open = false;
      setOpen(false);
    };
    window.addEventListener('saika-operator-session-change', close);
    return () => window.removeEventListener('saika-operator-session-change', close);
  }, []);
  return (
    <details ref={details} className="mt-4" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer text-sm">Result distribution notices</summary>
      {open && <NoticeWorkspace {...scope} />}
    </details>
  );
}

function NoticeWorkspace({ eventId, resultScope }: ResultNoticeScope) {
  const [data, setData] = useState<ResultNoticeRegisterDto | null>(null);
  const { busy, error, run } = useAsyncAction();
  useEffect(() => {
    let active = true;
    void run(async () => {
      const loaded = unwrap(await resultPublicationService.getNoticeRegister({ eventId, resultScope }));
      if (active) setData(loaded);
    });
    return () => {
      active = false;
    };
  }, [eventId, resultScope, run]);
  const [selected, setSelected] = useState('');
  const [channel, setChannel] = useState<ResultNoticeRequest['channel']>('EMAIL');
  const [officialPosting, setOfficialPosting] = useState(false);
  const [artifactSha256, setArtifactSha256] = useState('');
  const [designationReference, setDesignation] = useState('');
  const [id, setId] = useState(() => crypto.randomUUID());
  const latest = data?.editions.at(-1);
  const edition = data?.editions.find((entry) => entry.publicationId === selected) ?? latest;
  const request = edition
    ? {
        eventId,
        resultScope,
        publicationId: edition.publicationId,
        channel,
        officialPosting,
        ...(officialPosting ? { designationReference: designationReference.trim() } : {}),
      }
    : null;
  async function save(input: RecordResultNotice) {
    return run(async () => setData(unwrap(await resultPublicationService.recordNotice(input))));
  }
  async function delivery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request) return;
    const form = event.currentTarget;
    const f = new FormData(form);
    if (
      await save({
        ...request,
        id,
        kind: 'DELIVERY',
        ...(artifactSha256.trim() ? { artifactSha256: artifactSha256.trim() } : {}),
        audience: val(f, 'audience'),
        reference: val(f, 'reference'),
        occurredAt: new Date(val(f, 'occurredAt')).toISOString(),
        recordedBy: val(f, 'recordedBy') || undefined,
      })
    ) {
      setId(crypto.randomUUID());
      form.reset();
    }
  }
  return (
    <div className="mt-2 space-y-3 text-xs">
      {error && <InlineError>{error}</InlineError>}
      {data && !edition && <p>No results have been published for this event.</p>}
      {data && edition && request && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className={stackedLabelClass}>
              Published edition
              <select
                className={inputClass}
                value={edition.publicationId}
                onChange={(e) => setSelected(e.target.value)}
              >
                {data.editions.map((e) => (
                  <option key={e.publicationId} value={e.publicationId}>
                    Version {e.version} · {e.purpose}
                  </option>
                ))}
              </select>
            </label>
            <label className={stackedLabelClass}>
              Distribution channel
              <select
                className={inputClass}
                value={channel}
                onChange={(e) => setChannel(e.target.value as typeof channel)}
              >
                {Object.entries(channels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <input type="checkbox" checked={officialPosting} onChange={(e) => setOfficialPosting(e.target.checked)} />{' '}
              Official posting on the designated channel
            </label>
            {officialPosting && (
              <label className={stackedLabelClass}>
                Channel designation reference
                <input
                  className={inputClass}
                  value={designationReference}
                  onChange={(e) => setDesignation(e.target.value)}
                  maxLength={1000}
                />
              </label>
            )}
          </div>
          <Button
            size="sm"
            disabled={
              busy ||
              edition.publicationId !== latest?.publicationId ||
              (officialPosting && !designationReference.trim())
            }
            onClick={() =>
              void run(async () => {
                const notice = unwrap(await resultPublicationService.prepareNotice(request));
                download(notice);
                setArtifactSha256(notice.sha256);
              })
            }
          >
            Download recipient notice
          </Button>
          <form onSubmit={(event) => void delivery(event)} className="grid gap-2 sm:grid-cols-2">
            <label className={stackedLabelClass}>
              Notice file SHA-256 (if prepared in Director)
              <input
                className={inputClass}
                value={artifactSha256}
                onChange={(e) => setArtifactSha256(e.target.value)}
                pattern="[0-9a-f]{64}"
              />
            </label>
            <label className={stackedLabelClass}>
              Recipients
              <input name="audience" className={inputClass} required maxLength={500} />
            </label>
            <label className={stackedLabelClass}>
              Delivered or posted at
              <input name="occurredAt" type="datetime-local" step="0.001" className={inputClass} required />
            </label>
            <label className={stackedLabelClass}>
              Delivery record reference
              <input name="reference" className={inputClass} required maxLength={1000} />
            </label>
            <label className={stackedLabelClass}>
              Delivery recorded by (if signed out)
              <input name="recordedBy" className={inputClass} maxLength={200} />
            </label>
            <Button size="sm" type="submit" disabled={busy || (officialPosting && !designationReference.trim())}>
              Record completed delivery
            </Button>
          </form>
          {data.records
            .filter((r) => r.details.kind === 'DELIVERY')
            .map((r) => {
              if (r.details.kind !== 'DELIVERY') return null;
              const original = data.editions.find((e) => e.publicationId === r.publicationId)!;
              return (
                <details key={r.id} className="rounded border border-vscode-border p-2">
                  <summary>
                    Version {original.version} · {original.purpose} · {channels[r.details.channel]} ·{' '}
                    {r.details.officialPosting ? 'Official posting' : 'Information copy'} · {r.details.audience}
                  </summary>
                  <p>
                    {r.details.artifactSha256 && (
                      <span className="break-all">File SHA-256 {r.details.artifactSha256} · </span>
                    )}
                    {r.occurredAt} · {r.details.reference} · Recorded by {r.recordedBy}
                    {r.details.designationReference && ` · ${r.details.designationReference}`}
                  </p>
                  {data.records
                    .filter((item) => item.deliveryId === r.id)
                    .map(
                      (item) =>
                        item.details.kind === 'FOLLOW_UP' && (
                          <p key={item.id}>
                            {outcomes[item.details.outcome]} · {item.occurredAt} · {item.details.reference} ·{' '}
                            {item.recordedBy}
                            {item.details.replacementPublicationId &&
                              ` · Replacement ${item.details.replacementPublicationId}`}
                          </p>
                        ),
                    )}
                  <NoticeFollowUp
                    scope={{ eventId, resultScope }}
                    deliveryId={r.id}
                    later={data.editions.filter((e) => e.version > original.version)}
                    busy={busy}
                    save={save}
                  />
                </details>
              );
            })}
        </>
      )}
    </div>
  );
}

function val(data: FormData, key: string) {
  return String(data.get(key) ?? '').trim();
}

function NoticeFollowUp({
  scope,
  deliveryId,
  later,
  busy,
  save,
}: {
  scope: ResultNoticeScope;
  deliveryId: string;
  later: ResultNoticeRegisterDto['editions'];
  busy: boolean;
  save: (input: RecordResultNotice) => Promise<boolean>;
}) {
  const [id, setId] = useState(() => crypto.randomUUID());
  const [outcome, setOutcome] = useState<keyof typeof outcomes>('RECIPIENT_NOTIFIED');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (
      await save({
        ...scope,
        id,
        kind: 'FOLLOW_UP',
        deliveryId,
        outcome,
        ...(outcome === 'REPLACEMENT_SENT' ? { replacementPublicationId: val(data, 'replacement') } : {}),
        reference: val(data, 'reference'),
        occurredAt: new Date(val(data, 'occurredAt')).toISOString(),
        recordedBy: val(data, 'recordedBy') || undefined,
      })
    ) {
      setId(crypto.randomUUID());
      form.reset();
    }
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="mt-2 grid gap-2 sm:grid-cols-2">
      <label className={stackedLabelClass}>
        Copy follow-up
        <select className={inputClass} value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
          {Object.entries(outcomes).map(([key, label]) => (
            <option key={key} value={key} disabled={key === 'REPLACEMENT_SENT' && later.length === 0}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {outcome === 'REPLACEMENT_SENT' && (
        <label className={stackedLabelClass}>
          Replacement edition
          <select className={inputClass} name="replacement" required defaultValue="">
            <option value="">Select edition</option>
            {later.map((e) => (
              <option key={e.publicationId} value={e.publicationId}>
                Version {e.version} · {e.purpose}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className={stackedLabelClass}>
        Follow-up time
        <input type="datetime-local" step="0.001" className={inputClass} name="occurredAt" required />
      </label>
      <label className={stackedLabelClass}>
        Follow-up record reference
        <input className={inputClass} name="reference" required maxLength={1000} />
      </label>
      <label className={stackedLabelClass}>
        Follow-up recorded by (if signed out)
        <input className={inputClass} name="recordedBy" maxLength={200} />
      </label>
      <Button type="submit" size="sm" disabled={busy}>
        Record follow-up
      </Button>
    </form>
  );
}
