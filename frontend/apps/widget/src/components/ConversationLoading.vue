<template>
  <div class="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-sm">
    <template v-if="failed">
      <p role="alert">{{ $t('conversation.couldNotFetch') }}</p>
      <Button variant="outline" @click="$emit('retry')">{{ $t('globals.terms.tryAgain') }}</Button>
    </template>
    <Spinner v-else :absolute="false" :text="$t('globals.terms.loading')" />
  </div>
</template>

<script setup>
import { Button } from '@shared-ui/components/ui/button'
import { Spinner } from '@shared-ui/components/ui/spinner'

defineProps({ failed: Boolean })
defineEmits(['retry'])
</script>
