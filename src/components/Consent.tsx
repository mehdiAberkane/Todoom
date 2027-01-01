import { t } from "../lib/i18n";

/** A question before contacting something a board names, or the refusal given, which may be changed. */
export function Consent({ title, why, onAllow, onRefuse }: { title: string; why: string; onAllow: () => void; onRefuse?: () => void }) {
  return (
    <div className="reviews-host">
      <p>
        <strong>{title}</strong>
      </p>
      <p className="hint">{why}</p>
      <div className="reviews-host-actions">
        <button className="btn-primary small" onClick={onAllow}>
          {t("reviews.host.allow")}
        </button>
        {onRefuse && (
          <button className="btn-ghost small" onClick={onRefuse}>
            {t("reviews.host.refuse")}
          </button>
        )}
      </div>
    </div>
  );
}
