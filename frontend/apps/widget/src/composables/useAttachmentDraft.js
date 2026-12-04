import { onBeforeUnmount, shallowRef } from 'vue'

export function useAttachmentDraft(canAttach) {
  const attachment = shallowRef(null)
  const imageMime = (file) => {
    if (file?.type) return file.type.startsWith('image/') ? file.type : ''
    const extension = file?.name.match(/\.(png|jpe?g|gif|webp)$/i)?.[1].toLowerCase()
    return extension ? `image/${extension === 'jpg' ? 'jpeg' : extension}` : ''
  }

  const clearAttachment = () => {
    if (attachment.value?.previewUrl) URL.revokeObjectURL(attachment.value.previewUrl)
    attachment.value = null
  }

  const addFiles = (files) => {
    // The widget API allows one attachment per message. Ignore repeat events
    // while the draft has a file, including events forwarded by a WebView.
    const file = files?.[0]
    if (!canAttach() || attachment.value || !file) return
    const mime = imageMime(file)
    const previewUrl = mime && mime !== 'image/svg+xml'
      ? URL.createObjectURL?.(file)
      : ''
    attachment.value = { file, previewUrl }
  }

  const getImage = (data) => {
    if (!data) return undefined
    let file = Array.from(data.files || []).find(imageMime)
    if (!file) {
      file = Array.from(data.items || [])
        .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
        .map(item => item.getAsFile())
        .find(imageMime)
    }
    if (file && !file.type) {
      return new File([file], file.name, { type: imageMime(file), lastModified: file.lastModified })
    }
    return file
  }

  const handlePaste = (event) => {
    if (event.defaultPrevented || !canAttach()) return
    const file = getImage(event.clipboardData)
    if (!file) return
    event.preventDefault()
    event.stopPropagation()
    addFiles([file])
  }

  const hasFiles = (data) => data?.files?.length || Array.from(data?.types || []).includes('Files')

  const handleDragOver = (event) => {
    if (event.defaultPrevented || !hasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = canAttach() && !attachment.value ? 'copy' : 'none'
  }

  const handleDrop = (event) => {
    if (!hasFiles(event.dataTransfer)) return
    const alreadyHandled = event.defaultPrevented
    event.preventDefault()
    if (alreadyHandled || !canAttach()) return
    const file = getImage(event.dataTransfer)
    if (!file) return
    event.stopPropagation()
    addFiles([file])
  }

  onBeforeUnmount(clearAttachment)
  return { attachment, handlePaste, handleDragOver, handleDrop, clearAttachment }
}
