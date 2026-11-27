import { BrowserIcon } from "@phosphor-icons/react/Browser";
import { ArrowUpRightIcon } from "@phosphor-icons/react/ArrowUpRight";
import { ChatCircleDotsIcon } from "@phosphor-icons/react/ChatCircleDots";
import { EnvelopeSimpleIcon } from "@phosphor-icons/react/EnvelopeSimple";
import { GithubLogoIcon } from "@phosphor-icons/react/GithubLogo";
import { PhoneIcon } from "@phosphor-icons/react/Phone";
import { SlackLogoIcon } from "@phosphor-icons/react/SlackLogo";
import { TelegramLogoIcon } from "@phosphor-icons/react/TelegramLogo";
import { VideoCameraIcon } from "@phosphor-icons/react/VideoCamera";
import { XLogoIcon } from "@phosphor-icons/react/XLogo";
import { type ReactNode, useId } from "react";

import type {
  AionAgentProfileChannel,
  AionAgentProfileNetworkType,
} from "./profile";
import {
  DEFAULT_AION_APP_BASE_URL,
  getAionAgentProfileChannelDestination,
} from "./profile/channel-destination";

/** Props for the active distribution channels of one agent identity. */
export interface AionAgentChannelsProps {
  readonly channels: readonly AionAgentProfileChannel[];
  readonly identityId: string;
  /** Root used for Aion Chat and Agent Card links. */
  readonly appBaseUrl?: string;
}

function channelIcon(networkType: AionAgentProfileNetworkType): ReactNode {
  switch (networkType) {
    case "GitHub":
      return <GithubLogoIcon aria-hidden="true" />;
    case "Slack":
      return <SlackLogoIcon aria-hidden="true" />;
    case "Telegram":
    case "TelegramBot":
      return <TelegramLogoIcon aria-hidden="true" />;
    case "Twitter":
      return <XLogoIcon aria-hidden="true" />;
    case "Voice":
      return <PhoneIcon aria-hidden="true" />;
    case "AgentMail":
      return <EnvelopeSimpleIcon aria-hidden="true" />;
    case "Meet":
      return <VideoCameraIcon aria-hidden="true" />;
    case "AionChat":
      return <BrowserIcon aria-hidden="true" />;
    case "A2A":
    case "Aion":
    case "Sms":
      return <ChatCircleDotsIcon aria-hidden="true" />;
  }
}

function channelTitle(networkType: AionAgentProfileNetworkType): string {
  switch (networkType) {
    case "AionChat":
      return "Aion Chat";
    case "AgentMail":
      return "Email";
    case "Meet":
      return "Google Meet";
    case "TelegramBot":
      return "Telegram Bot";
    case "Twitter":
      return "X";
    case "Voice":
      return "Telephone";
    case "Sms":
      return "SMS";
    default:
      return networkType;
  }
}

function channelAccount(channel: AionAgentProfileChannel): string {
  const identity = channel.serviceIdentity;
  return (
    identity?.userName?.trim() ||
    identity?.name?.trim() ||
    identity?.networkUserId?.trim() ||
    channel.projectName
  );
}

function channelTooltip(
  action: string | undefined,
  scope: string,
): string {
  const label = action ?? "Native link unavailable";
  return scope ? `${label} · ${scope}` : label;
}

interface ChannelProps {
  readonly appBaseUrl: string;
  readonly channel: AionAgentProfileChannel;
  readonly identityId: string;
}

function Channel({ appBaseUrl, channel, identityId }: ChannelProps) {
  const title = channelTitle(channel.networkType);
  const account = channelAccount(channel);
  const scope = [channel.projectName, channel.agentEnvironmentName]
    .filter(Boolean)
    .join(" · ");
  const destination = getAionAgentProfileChannelDestination(
    channel,
    { agentIdentityId: identityId, appBaseUrl },
  );
  const content = (
    <>
      <span className="aion-chat__profile-channel-icon">
        {channelIcon(channel.networkType)}
      </span>
      <span className="aion-chat__profile-channel-content">
        <strong>{title}</strong>
        <span>{account}</span>
      </span>
      {destination ? (
        <span className="aion-chat__profile-channel-action" aria-hidden="true">
          <ArrowUpRightIcon />
        </span>
      ) : null}
    </>
  );
  return (
    <li>
      {destination ? (
        <a
          className="aion-chat__profile-channel"
          href={destination.href}
          rel="noreferrer"
          target={destination.target === "external" ? "_blank" : undefined}
          title={channelTooltip(destination.label, scope)}
          aria-label={`${destination.label}: ${account}`}
          data-network={channel.networkType}
        >
          {content}
        </a>
      ) : (
        <div
          className="aion-chat__profile-channel"
          data-network={channel.networkType}
          title={channelTooltip(undefined, scope)}
        >
          {content}
        </div>
      )}
    </li>
  );
}

/** Displays one row per distribution and its available channel action. */
export function AionAgentChannels({
  channels,
  identityId,
  appBaseUrl = DEFAULT_AION_APP_BASE_URL,
}: AionAgentChannelsProps) {
  const channelsTitleId = useId();
  return (
    <section
      className="aion-chat__profile-channels"
      aria-labelledby={channelsTitleId}
    >
      <h3 id={channelsTitleId}>Channels</h3>
      {channels.length ? (
        <ul>
          {channels.map((channel) => (
            <Channel
              key={channel.distributionId}
              appBaseUrl={appBaseUrl}
              channel={channel}
              identityId={identityId}
            />
          ))}
        </ul>
      ) : (
        <p>No active distribution connections.</p>
      )}
    </section>
  );
}
