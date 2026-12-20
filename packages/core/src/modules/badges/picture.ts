/**
 * A picture a community keeps (a badge's image, a member's picture on a card): the reference that names it, and its
 * bytes read back. The community's own re-encoded copy, named by its digest, never a URL; the bytes are shown only
 * when they match the digest.
 *
 * @module badges/picture
 */
import { TypedArrayEncoder } from '@credo-ts/core'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

/** The picture types a phone shows. A card may also name `image/avif`, which is shown as no picture. */
export const PICTURE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const
export type PictureMediaType = (typeof PICTURE_MEDIA_TYPES)[number]

/**
 * A picture on a card (`CardBlobRef`, VTC 0.13 and later): the community's own re-encoded copy, named by its digest,
 * never a URL. Its bytes are read with `images/get` and shown only when they match the digest.
 */
export interface CardPicture {
  /** Lowercase hex SHA-256 of the stored bytes. */
  sha256: string
  mediaType: PictureMediaType
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined)

const SHA256_HEX = /^[0-9a-f]{64}$/
const BASE64URL = /^[A-Za-z0-9_-]+$/
/** The most bytes a stored picture has (`CardBlobRef.size`). */
export const PICTURE_MAX_BYTES = 262_144

/** A picture type a phone shows, or undefined. */
export const pictureType = (v: unknown): PictureMediaType | undefined =>
  (PICTURE_MEDIA_TYPES as readonly unknown[]).includes(v) ? (v as PictureMediaType) : undefined

/** A `CardBlobRef` as a picture to read; undefined for anything else, or a type a phone doesn't show. */
export function pictureOf(v: unknown): CardPicture | undefined {
  const ref = obj(v)
  const digest = str(ref?.sha256)
  const mediaType = pictureType(ref?.mediaType)
  return digest && SHA256_HEX.test(digest) && mediaType ? { sha256: digest, mediaType } : undefined
}

/**
 * An `images/get/0.1` answer as a `data:` URI, only when it is the picture asked for: the answer names its digest, the
 * bytes are within the size a card holds, and their SHA-256 is that digest. Anything else is no picture.
 */
export function parsePicture(payload: unknown, wanted: CardPicture): string | undefined {
  const p = obj(payload)
  const image = pictureOf(p?.image)
  const data = str(p?.data)
  if (!image || image.sha256 !== wanted.sha256 || !data || !BASE64URL.test(data)) return undefined
  let bytes: Uint8Array
  try {
    bytes = TypedArrayEncoder.fromBase64Url(data)
  } catch {
    return undefined
  }
  if (bytes.length === 0 || bytes.length > PICTURE_MAX_BYTES || bytesToHex(sha256(bytes)) !== wanted.sha256)
    return undefined
  return `data:${image.mediaType};base64,${TypedArrayEncoder.toBase64(bytes)}`
}
