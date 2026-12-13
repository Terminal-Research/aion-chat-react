import { type ReactNode, useCallback, useState } from "react";

import { AionChatDialog } from "./AionChatDialog";

interface ImagePartProps {
  readonly name: string;
  readonly fallback: ReactNode;
}

interface AionChatImagePartProps extends ImagePartProps {
  readonly url?: string;
  readonly bytes?: string;
  readonly mediaType: string;
}

function embeddedImageUrl(bytes: string, mediaType: string): string | undefined {
  try {
    const binary = atob(bytes);
    if (!binary) return undefined;
    // Keep XML images on an opaque origin if opened outside the image viewer.
    if (mediaType.endsWith("+xml")) {
      return `data:${mediaType};base64,${bytes}`;
    }
    const data = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      data[index] = binary.charCodeAt(index);
    }
    return URL.createObjectURL(new Blob([data], { type: mediaType }));
  } catch {
    // Invalid base64 or a host without object URLs keeps the attachment label.
    return undefined;
  }
}

/** Keep a local object URL alive only while its embedded image is mounted. */
export function AionChatImagePart({
  url,
  bytes,
  mediaType,
  name,
  fallback,
}: AionChatImagePartProps) {
  const [localUrl, setLocalUrl] = useState<string>();
  const attach = useCallback((container: HTMLDivElement | null) => {
    if (!container || url || !bytes) return;
    const src = embeddedImageUrl(bytes, mediaType);
    setLocalUrl(src);
    if (src?.startsWith("blob:")) return () => URL.revokeObjectURL(src);
  }, [url, bytes, mediaType]);
  const src = url ?? localUrl;

  return (
    <div className="aion-chat__image-part" ref={attach}>
      {src ? (
        <ImagePreview key={src} url={src} name={name} fallback={fallback} />
      ) : fallback}
    </div>
  );
}

/** A new source starts a fresh preview, including after a failed image load. */
function ImagePreview({
  url,
  name,
  fallback,
}: ImagePartProps & { readonly url: string }) {
  const [view, setView] = useState<"preview" | "expanded" | "failed">("preview");

  if (view === "failed") return fallback;
  return (
    <>
      <button
        className="aion-chat__image-preview"
        type="button"
        aria-label={`Expand ${name}`}
        aria-haspopup="dialog"
        onClick={() => setView("expanded")}
      >
        <img
          src={url}
          alt={name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setView("failed")}
        />
      </button>
      {view === "expanded" && (
        <AionChatDialog
          className="aion-chat__image-dialog"
          title={name}
          closeLabel="Close image"
          onRequestClose={() => setView("preview")}
        >
          <div className="aion-chat__image-dialog-body">
            <img
              src={url}
              alt={name}
              referrerPolicy="no-referrer"
              onError={() => setView("failed")}
            />
          </div>
        </AionChatDialog>
      )}
    </>
  );
}
