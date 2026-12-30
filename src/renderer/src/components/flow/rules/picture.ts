// A picture as an icon: its middle, square and small, kept with the board itself.
import { isPersonPicture } from '../../../../../shared/person-picture'

const SIDE = 96
export async function iconFrom(file: File): Promise<string | undefined> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const m = Math.min(img.naturalWidth, img.naturalHeight) || SIDE
    const paper = document.createElement('canvas')
    paper.width = paper.height = SIDE
    paper.getContext('2d')!.drawImage(img, (img.naturalWidth - m) / 2, (img.naturalHeight - m) / 2, m, m, 0, 0, SIDE, SIDE)
    // Where WebP can't be written a PNG comes back: a photo is too big as one, and goes as a JPEG.
    return [paper.toDataURL('image/webp', 0.86), paper.toDataURL('image/jpeg', 0.86)].find(isPersonPicture)
  } catch {
    return undefined
  } finally {
    URL.revokeObjectURL(url)
  }
}
