<script setup>
import DefaultTheme from 'vitepress/theme'
</script>

<template>
  <DefaultTheme.Layout>
    <template #nav-bar-content-before>
      <nav class="site-links" aria-label="Knowledge Doc">
        <a href="/" target="_self">Product</a>
        <a href="/workspace" target="_self">Workspace</a>
      </nav>
    </template>
    <template #nav-screen-content-before>
      <nav class="mobile-site-links" aria-label="Knowledge Doc">
        <a href="/" target="_self">Product</a>
        <a href="/workspace" target="_self">Workspace</a>
      </nav>
    </template>
  </DefaultTheme.Layout>
</template>

<style scoped>
.site-links { display: none; align-items: center; gap: 1.25rem; margin-inline-start: 1.25rem; font-size: 14px; font-weight: 500; }
.site-links a:hover, .mobile-site-links a:hover { color: var(--vp-c-brand-1); }
.mobile-site-links { display: grid; font-size: 14px; font-weight: 500; }
.mobile-site-links a { padding: 12px 0; border-bottom: 1px solid var(--vp-c-divider); }
@media (min-width: 768px) { .site-links { display: flex; } }
</style>
