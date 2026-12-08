/**
 * A downloadable MP4 rendition of an X video or animated GIF.
 */
export interface VideoVariant {
  /**
   * Video bitrate in bits per second, or zero when unavailable.
   */
  bitrate: number
  /**
   * Video height in pixels, or zero when the URL has no dimensions.
   */
  height: number
  /**
   * Validated HTTPS MP4 URL hosted on video.twimg.com.
   */
  url: string
  /**
   * Video width in pixels, or zero when the URL has no dimensions.
   */
  width: number
}

/**
 * Downloadable media types recognized from X metadata or a matching GIF preview.
 */
export type VideoMediaKind = 'animated_gif' | 'video'

/**
 * One video or animation associated with an X post.
 */
export interface VideoMedia {
  /**
   * Whether an HLS stream exists, including media with no downloadable MP4.
   */
  hasHls: boolean
  /**
   * Media identifier from the response, or a locally generated fallback.
   */
  id: string
  /**
   * Downloadable MP4 versions ordered by pixel count and then bitrate.
   */
  variants: VideoVariant[]
  /**
   * Recognized X media type. Unknown sources and older captures may omit it.
   */
  kind?: VideoMediaKind
}

/**
 * Normalized post or standalone broadcast entry shown in the download workspace.
 */
export interface VideoPost {
  /**
   * Post identifier kept as a string to preserve large snowflake IDs.
   */
  id: string
  /**
   * Videos and animated GIFs belonging to this post in media order.
   */
  media: VideoMedia[]
  /**
   * Post text for display, limited to 280 characters when normalized.
   */
  text: string
  /**
   * Author screen name without the @ prefix, when available.
   */
  author?: string
  /**
   * Broadcast represented by this replay entry.
   */
  broadcastId?: string
  /**
   * Post creation time normalized to an ISO 8601 string, when available.
   */
  createdAt?: string
  /**
   * Broadcast shared by a timeline card.
   */
  relatedBroadcastId?: string
}

/**
 * Snapshot of downloadable media available to the current tab.
 */
export interface PageVideos {
  /**
   * Whether the page response capture script has announced readiness.
   */
  captureReady: boolean
  /**
   * Captured posts associated with the current page or visible timeline.
   */
  posts: VideoPost[]
  /**
   * Post identifier in the current page URL, when viewing a post.
   */
  currentPostId?: string
}

/**
 * Validated request to fetch one source rendition for a post's media item.
 */
export interface DownloadRequest {
  /**
   * One-based position of the video within its post, from 1 to 16.
   */
  mediaIndex: number
  /**
   * Identifier of the post that owns the requested video.
   */
  postId: string
  /**
   * Message discriminator for a single-video download request.
   */
  type: 'download-video'
  /**
   * Validated HTTPS MP4 URL hosted on video.twimg.com.
   */
  url: string
  /**
   * Author screen name without the @ prefix, when available.
   */
  author?: string
  /**
   * Post creation time normalized to an ISO 8601 string, when available.
   */
  createdAt?: string
  /**
   * X media type used to choose the output format.
   */
  kind?: VideoMediaKind
}

/**
 * Acceptance or failure reported by the native MP4 download manager.
 */
export type DownloadResult =
  | {
      /**
       * Accepted native identifier, or a negative identifier for a queued task.
       */
      downloadId: number
      /**
       * Indicates that the queue or browser accepted or already owns the task.
       */
      ok: true
    }
  | {
      /**
       * Application error code or native browser message describing the failure.
       */
      error: string
      /**
       * Indicates that the download could not be started.
       */
      ok: false
    }
