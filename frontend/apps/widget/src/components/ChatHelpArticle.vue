<script setup>
import { onMounted, ref } from 'vue'
import { ArrowLeft } from 'lucide-vue-next'
import { Button } from '@shared-ui/components/ui/button'
import ArticleReader from '@widget/components/ArticleReader.vue'
import CloseWidgetButton from '@widget/components/CloseWidgetButton.vue'
import ConversationLoading from '@widget/components/ConversationLoading.vue'
import api from '@widget/api/index.js'

const props = defineProps({
  link: { type: Object, required: true }
})
defineEmits(['back'])

const article = ref(null)
const failed = ref(false)
const backButton = ref(null)

async function loadArticle() {
  failed.value = false
  try {
    const response = await api.getHelpArticle(props.link.slug, props.link.locale)
    article.value = response.data.data
  } catch {
    failed.value = true
  }
}

onMounted(() => {
  backButton.value?.$el?.focus()
  loadArticle()
})
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <header class="flex items-center gap-2 border-b p-2">
      <Button
        ref="backButton"
        type="button"
        variant="ghost"
        size="sm"
        :aria-label="$t('globals.messages.goBack')"
        @click="$emit('back')"
      >
        <ArrowLeft aria-hidden="true" />
      </Button>
      <h3 class="min-w-0 flex-1 truncate text-sm font-semibold">
        {{ article?.title || link.title }}
      </h3>
      <CloseWidgetButton />
    </header>
    <div v-if="article" class="min-h-0 flex-1 overflow-auto">
      <ArticleReader :article="article" :base-url="link.baseUrl" />
    </div>
    <div v-else-if="failed" role="alert" class="p-4 text-sm">
      <p>{{ $t('globals.messages.helpLoadError') }}</p>
      <Button type="button" variant="outline" class="mt-2" @click="loadArticle">
        {{ $t('globals.terms.tryAgain') }}
      </Button>
    </div>
    <ConversationLoading v-else />
  </div>
</template>
