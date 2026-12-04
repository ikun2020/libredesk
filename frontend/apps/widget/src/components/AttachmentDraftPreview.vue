<template>
  <div class="flex min-w-0 items-center gap-2 rounded-md border bg-muted/30 p-2">
    <img
      v-if="attachment.previewUrl"
      :src="attachment.previewUrl"
      alt=""
      class="size-12 shrink-0 rounded object-contain"
    />
    <Paperclip v-else class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    <span class="min-w-0 flex-1 truncate text-sm" :title="attachment.file.name">
      {{ attachment.file.name }}
    </span>
    <Button
      type="button"
      variant="ghost"
      size="icon"
      class="size-9 shrink-0"
      :aria-label="$t('globals.terms.remove')"
      :disabled="disabled"
      @click="$emit('remove')"
    >
      <X class="size-4" aria-hidden="true" />
    </Button>
  </div>
</template>

<script setup>
import { Paperclip, X } from 'lucide-vue-next'
import { Button } from '@shared-ui/components/ui/button'

defineProps({
  attachment: { type: Object, required: true },
  disabled: Boolean
})
defineEmits(['remove'])
</script>
