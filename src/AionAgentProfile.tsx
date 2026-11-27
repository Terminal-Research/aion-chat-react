import {
  type HTMLAttributes,
  type ReactNode,
  useEffect,
  useState,
} from "react";

import { AionAgentAvatar } from "./AionAgentAvatar";
import { AionAgentChannels } from "./AionAgentChannels";
import { AionChatDialog } from "./AionChatDialog";
import { AionCopyButton } from "./AionCopyButton";
import {
  AionAgentProfileError,
  type AionAgentProfileDetail,
  type AionAgentProfileSource,
} from "./profile";

/** One host-defined row appended to the shared profile details. */
export interface AionAgentProfileAdditionalDetail {
  readonly id: string;
  readonly label: string;
  readonly value: ReactNode;
  readonly title?: string;
}

interface AionAgentProfileCommonProps
  extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  readonly additionalDetails?: readonly AionAgentProfileAdditionalDetail[];
  /** Root used for Aion-owned channel destinations. */
  readonly appBaseUrl?: string;
}

interface AionAgentProfileDetailProps {
  readonly detail: AionAgentProfileDetail;
  readonly identityId?: never;
  readonly source?: never;
}

interface AionAgentProfileLazyProps {
  readonly detail?: never;
  readonly identityId: string;
  readonly source: AionAgentProfileSource;
}

/** Props for either a preloaded or lazily resolved Aion profile. */
export type AionAgentProfileProps = AionAgentProfileCommonProps &
  (AionAgentProfileDetailProps | AionAgentProfileLazyProps);

/** Props for the shared Aion profile modal. */
export type AionAgentProfileDialogProps = AionAgentProfileProps & {
  readonly open: boolean;
  readonly onClose: () => void;
};

interface ProfileLoadResult {
  readonly identityId: string;
  readonly request: number;
  readonly detail?: AionAgentProfileDetail;
  readonly error?: Error;
}

function displayName(detail: AionAgentProfileDetail): string {
  return detail.identity.name ?? detail.identity.atName ?? detail.identity.id;
}

interface IdentityHeading {
  readonly primary: string;
  readonly secondary?: string;
}

function identityHeading(detail: AionAgentProfileDetail): IdentityHeading {
  const name = detail.identity.name?.trim();
  const handle = detail.identity.atName?.trim().replace(/^@/u, "");
  if (handle && name) {
    return { primary: handle, secondary: name };
  }
  return { primary: handle || name || detail.identity.id };
}

function websiteHref(value: string | undefined): string | undefined {
  const website = value?.trim();
  if (!website) {
    return undefined;
  }
  try {
    const url = new URL(
      /^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(website)
        ? website
        : `https://${website}`,
    );
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

interface ProfileFieldProps {
  readonly children: ReactNode;
  readonly label: string;
  readonly title?: string;
}

function ProfileField({ children, label, title }: ProfileFieldProps) {
  return (
    <div className="aion-chat__profile-field">
      <dt title={title}>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

interface ProfileContactProps {
  readonly href: string;
  readonly label: string;
  readonly target?: "_blank";
  readonly value: string;
}

function ProfileContact({ href, label, target, value }: ProfileContactProps) {
  return (
    <ProfileField label={label}>
      <span className="aion-chat__profile-contact">
        <a
          className="aion-chat__profile-contact-link"
          href={href}
          rel={target ? "noreferrer" : undefined}
          target={target}
          title={value}
        >
          {value}
        </a>
        <AionCopyButton
          className="aion-chat__profile-copy"
          label={label.toLowerCase()}
          text={value}
        />
      </span>
    </ProfileField>
  );
}

interface ProfileContentProps extends AionAgentProfileCommonProps {
  readonly detail: AionAgentProfileDetail;
}

function ProfileContent({
  detail,
  additionalDetails = [],
  appBaseUrl,
  className,
  ...props
}: ProfileContentProps) {
  const { identity, channels } = detail;
  const name = displayName(detail);
  const heading = identityHeading(detail);
  const biography = identity.biography?.trim();
  const email = identity.email?.trim();
  const websiteValue = identity.website?.trim();
  const website = websiteHref(websiteValue);
  const hasDetails = Boolean(
    email || website || additionalDetails.length,
  );
  return (
    <article
      className={["aion-chat__profile", className].filter(Boolean).join(" ")}
      aria-label={`${name} profile`}
      {...props}
    >
      <header className="aion-chat__profile-summary">
        <AionAgentAvatar
          className="aion-chat__profile-avatar"
          title={name}
          imageUrl={identity.avatarImageUrl}
        />
        <div className="aion-chat__profile-identity">
          <span className="aion-chat__profile-type">
            {identity.agentType}
          </span>
          <div className="aion-chat__profile-heading">
            <h3>{heading.primary}</h3>
            {heading.secondary ? <p>{heading.secondary}</p> : null}
          </div>
        </div>
      </header>
      <div className="aion-chat__profile-body">
        {biography ? (
          <p className="aion-chat__profile-biography">
            {biography}
          </p>
        ) : null}
        {hasDetails ? (
          <dl className="aion-chat__profile-details">
            {email ? (
              <ProfileContact
                href={`mailto:${email}`}
                label="Email"
                value={email}
              />
            ) : null}
            {website && websiteValue ? (
              <ProfileContact
                href={website}
                label="Website"
                target="_blank"
                value={websiteValue}
              />
            ) : null}
            {additionalDetails.map((item) => (
              <ProfileField key={item.id} label={item.label} title={item.title}>
                {item.value}
              </ProfileField>
            ))}
          </dl>
        ) : null}
        <AionAgentChannels
          appBaseUrl={appBaseUrl}
          channels={channels}
          identityId={identity.id}
        />
      </div>
    </article>
  );
}

function LazyProfile({
  identityId,
  source,
  ...props
}: AionAgentProfileCommonProps & AionAgentProfileLazyProps) {
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<ProfileLoadResult>();
  const current =
    result?.identityId === identityId && result.request === request
      ? result
      : undefined;

  useEffect(() => {
    const controller = new AbortController();
    source.load(identityId, { signal: controller.signal }).then(
      (detail) => {
        if (!controller.signal.aborted) {
          setResult({ identityId, request, detail });
        }
      },
      (value: unknown) => {
        if (!controller.signal.aborted) {
          const error =
            value instanceof Error
              ? value
              : new Error("The Aion profile could not be loaded.");
          setResult({ identityId, request, error });
        }
      },
    );
    return () => controller.abort();
  }, [identityId, request, source]);

  if (current?.detail) {
    return <ProfileContent detail={current.detail} {...props} />;
  }
  if (current?.error) {
    const retryable =
      !(current.error instanceof AionAgentProfileError) ||
      current.error.retryable;
    return (
      <div className="aion-chat__profile-status" role="alert">
        <p>{current.error.message}</p>
        {retryable ? (
          <button
            type="button"
            onClick={() => setRequest((value) => value + 1)}
          >
            Try again
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div className="aion-chat__profile-status" role="status">
      Loading Aion profile…
    </div>
  );
}

/** Renders a preloaded profile or lazily resolves one from its identity ID. */
export function AionAgentProfile(props: AionAgentProfileProps) {
  if (props.detail) {
    const { detail, ...contentProps } = props;
    return <ProfileContent detail={detail} {...contentProps} />;
  }
  return <LazyProfile {...props} />;
}

/** Renders an Aion profile in the shared modal shell when open. */
export function AionAgentProfileDialog({
  open,
  onClose,
  ...profileProps
}: AionAgentProfileDialogProps) {
  if (!open) {
    return null;
  }
  return (
    <AionChatDialog
      className="aion-chat__profile-dialog"
      title="Aion Profile"
      closeLabel="Close Aion profile"
      onRequestClose={onClose}
    >
      <AionAgentProfile {...profileProps} />
    </AionChatDialog>
  );
}
