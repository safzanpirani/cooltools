import { useRef, useState } from "react";
import { SCENE_NAMES, type SceneId } from "../gl/scenes";
import { cameraMessage, MediaError, openFile } from "../media";
import { canRecord, copyText, deliver, gifBlob, pictureBlob, shareUrl } from "../save";
import { stage } from "../stage";
import { useStore, type Source } from "../store";
import { useUi } from "../ui";
import { Icon } from "./icons";
import { Button, keepFocus, PHONE, Popover, Segments, useMedia } from "./parts";
import { useRecorder } from "./recorder";

export async function open(file: File | undefined | null) {
  if (!file) return;
  try {
    await openFile(file);
  } catch (e) {
    useUi.getState().say(e instanceof MediaError ? e.message : "That file couldn’t be opened.", true);
  }
}

export function FileButton({ children, accept, onFile, className, pressed }: { children: React.ReactNode; accept: string; onFile: (f: File) => void; className: string; pressed?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} aria-pressed={pressed} onClick={() => ref.current?.click()}>
        {children}
      </button>
      <input
        ref={ref}
        type="file"
        accept={accept}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onFile(f);
        }}
      />
    </>
  );
}

async function camera(facing: "user" | "environment") {
  try {
    await useStore.getState().startCamera(facing);
  } catch (e) {
    useUi.getState().say(cameraMessage(e), true);
  }
}

export async function share() {
  const url = shareUrl();
  history.replaceState(null, "", url);
  const { say } = useUi.getState();
  if (matchMedia("(pointer: coarse)").matches && navigator.share) {
    try {
      return await navigator.share({ url, title: "cooltools" });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
  }
  if (await copyText(url)) say("Link copied. It carries your effects, not your picture.");
  else say("The browser blocked copying. The link is in the address bar.", true);
}

export async function savePicture(type: "image/png" | "image/jpeg") {
  const { say } = useUi.getState();
  try {
    const how = await deliver(await pictureBlob(type));
    if (how) say(how === "shared" ? "Done" : "Picture saved");
  } catch {
    say(type === "image/png" ? "The picture couldn’t be saved. Try JPEG, which needs less memory." : "The picture couldn’t be saved.", true);
  }
}

/** The camera in use. Only the one facing the visitor is mirrored. */
const facingOf = (source: Source | null) => (source?.kind === "camera" && !source.mirror ? "environment" : "user");

// iPhones and iPads name Mac in here too, and their keyboards have ⌘
const MAC = navigator.userAgent.includes("Mac");

export function TopBar() {
  const phone = useMedia(PHONE);
  // tablets have two cameras as well
  const touch = useMedia("(pointer: coarse)");
  const source = useStore((s) => s.source);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const facing = facingOf(source);
  const onCamera = source?.kind === "camera";
  // with the camera switch the bar is too long for a phone
  const crowded = phone && onCamera;
  return (
    <header className="topbar">
      <h1 className="brand">cooltools</h1>
      <div className="group">
        <FileButton accept="image/*,video/*,.heic,.heif" onFile={open} className={`btn btn-main ${crowded ? "btn-icon" : ""}`}>
          <Icon name="image" />
          <span className={crowded ? "hidden" : undefined}>{phone ? "Open" : "Open photo or video"}</span>
        </FileButton>
        <SourceMenu />
        {onCamera && (phone || touch) && (
          <Button
            icon="flip"
            label="Switch camera"
            bare
            onClick={() => void camera(facing === "user" ? "environment" : "user")}
          />
        )}
      </div>
      <span className="grow" />
      <div className="group">
        <Button icon="undo" label="Undo" hint={MAC ? "⌘Z" : "Ctrl+Z"} bare disabled={!canUndo} onClick={undo} />
        <Button icon="redo" label="Redo" hint={MAC ? "⇧⌘Z" : "Ctrl+Shift+Z"} bare disabled={!canRedo} onClick={redo} />
      </div>
      <div className="group">
        <Button icon="share" label={touch && navigator.share !== undefined ? "Share link" : "Copy link"} bare={phone} onClick={share} />
        <SaveMenu phone={phone} />
      </div>
    </header>
  );
}

function SourceMenu() {
  const source = useStore((s) => s.source);
  const setScene = useStore((s) => s.setScene);
  return (
    <Popover align="left" title="Picture source" trigger={(p) => <Button icon="camera" label="Camera and samples" bare {...p} />}>
      {(close) => (
        <div className="menu">
          <button type="button" className="menu-item" onClick={() => { close(); void camera(facingOf(source)); }}>
            <Icon name="camera" />
            <span>{source?.kind === "camera" ? "Restart camera" : "Use camera"}</span>
          </button>
          <hr />
          {(Object.keys(SCENE_NAMES) as SceneId[]).map((id) => (
            <button key={id} type="button" className="menu-item" aria-pressed={source?.scene === id} onClick={() => { setScene(id); close(); }}>
              <Icon name={source?.scene === id ? "check" : "film"} />
              <span>{SCENE_NAMES[id]}</span>
            </button>
          ))}
        </div>
      )}
    </Popover>
  );
}

function SaveMenu({ phone }: { phone: boolean }) {
  const [type, setType] = useState<"image/png" | "image/jpeg">("image/png");
  const [length, setLength] = useState(5);
  const [busy, setBusy] = useState<string | null>(null);
  const [gif, setGif] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const record = useRecorder((s) => s.start);
  const say = useUi((s) => s.say);
  return (
    <Popover title="Save" trigger={(p) => <Button icon="save" label="Save" kind="main" bare={phone} {...p} />}>
      {(close) => {
        const [w, h] = stage.saveSize();
        return (
          <div className="save">
            <section>
              <h2>Picture</h2>
              <Segments label="File type" value={type} onChange={setType} options={[{ value: "image/png", label: "PNG" }, { value: "image/jpeg", label: "JPEG" }]} />
              <div className="save-row">
                <Button
                  kind="main"
                  icon="save"
                  label={busy === "picture" ? "Saving…" : `Save ${w} × ${h}`}
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy("picture");
                    await savePicture(type);
                    setBusy(null);
                    close();
                  }}
                />
                {typeof ClipboardItem !== "undefined" && window.isSecureContext && (
                  <Button
                    icon="copy"
                    label="Copy"
                    // disabled while it copies, it would lose the keyboard
                    disabled={busy !== null && busy !== "copy"}
                    onClick={async () => {
                      if (busy) return;
                      setBusy("copy");
                      try {
                        await navigator.clipboard.write([new ClipboardItem({ "image/png": pictureBlob("image/png") })]);
                        say("Picture copied");
                        close();
                      } catch {
                        say("The browser blocked copying. Save the picture instead.", true);
                      }
                      setBusy(null);
                    }}
                  />
                )}
              </div>
            </section>
            {canRecord() && (
              <section>
                <h2>Video</h2>
                <Segments label="Length" value={length} onChange={setLength} options={[{ value: 5, label: "5 s" }, { value: 10, label: "10 s" }, { value: 0, label: "Until I stop" }]} />
                <Button icon="film" label="Record" disabled={busy !== null} onClick={() => { close(); record(length); }} />
              </section>
            )}
            <section className="gif">
              <h2>GIF, 3 seconds</h2>
              {gif === null ? (
                <Button
                  icon="looks"
                  label="Make GIF"
                  disabled={busy !== null}
                  onClick={async () => {
                    keepFocus(() => {
                      setBusy("gif");
                      setGif(0);
                    }, ".gif button");
                    abort.current = new AbortController();
                    try {
                      const how = await deliver(await gifBlob(setGif, abort.current.signal));
                      if (how) say(how === "shared" ? "Done" : "GIF saved");
                    } catch (e) {
                      if (!(e instanceof DOMException)) say("The GIF couldn’t be made. Try again.", true);
                    }
                    keepFocus(() => {
                      setGif(null);
                      setBusy(null);
                    }, ".gif button");
                  }}
                />
              ) : (
                <div className="progress">
                  <progress value={gif} max={1} aria-label="GIF progress" />
                  <Button label="Cancel" onClick={() => abort.current?.abort()} />
                </div>
              )}
            </section>
          </div>
        );
      }}
    </Popover>
  );
}
