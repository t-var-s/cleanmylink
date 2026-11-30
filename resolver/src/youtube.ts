// YouTube puts a page's title about 850 KB into a page of 1.4 MB or more, far
// past the body cap, so the head tokenizer never reaches it. For a video, a
// Short, a live stream, an embed, or a playlist on youtube.com, the chain asks
// YouTube's oEmbed endpoint instead of fetching the page: a JSON answer of
// under 1 KB that carries the title. youtu.be links get there through their
// redirect to youtube.com/watch, which the chain follows as usual. Channel
// pages have no oEmbed and are fetched like any other page.

import { cleanText, META_CAPS, type Meta } from "./html";

const HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
]);
const VIDEO_PATHS = new Set(["shorts", "live", "embed", "v"]);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const LIST_ID = /^[A-Za-z0-9_-]{2,128}$/;

// The canonical address of the video or playlist `url` shows, or null when it
// shows neither.
export function youtubeTarget(url: URL): URL | null {
  if (!HOSTS.has(url.hostname)) return null;
  const parts = url.pathname.split("/").filter((part) => part !== "");

  let video: string | null = null;
  if (parts.length === 1 && parts[0] === "watch") video = url.searchParams.get("v");
  else if (parts.length === 2 && VIDEO_PATHS.has(parts[0]!)) video = parts[1]!;
  if (video !== null) {
    return VIDEO_ID.test(video) ? new URL(`https://www.youtube.com/watch?v=${video}`) : null;
  }

  if (parts.length === 1 && parts[0] === "playlist") {
    const list = url.searchParams.get("list");
    if (list !== null && LIST_ID.test(list)) return new URL(`https://www.youtube.com/playlist?list=${list}`);
  }
  return null;
}

export function oembedUrl(target: URL): string {
  return `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(target.href)}`;
}

// The meta in an oEmbed answer, or null without a usable title. oEmbed has no
// description; `author_name` is the channel, not a description of the video.
export function oembedMeta(answer: unknown, target: URL): Meta | null {
  if (typeof answer !== "object" || answer === null) return null;
  const { title, provider_name: provider } = answer as Record<string, unknown>;
  const cleanTitle = typeof title === "string" ? cleanText(title, META_CAPS.title) : null;
  if (cleanTitle === null) return null;
  const siteName = (typeof provider === "string" ? cleanText(provider, META_CAPS.siteName) : null) ?? "YouTube";
  return { title: cleanTitle, siteName, canonical: target.href };
}
