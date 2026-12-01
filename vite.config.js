import { defineConfig } from 'vite';

export default defineConfig({
    base: '/kmmzcode/',
    optimizeDeps: {
        exclude: ['browsercc']
    },

    server: {
        watch: {
            usePolling: true,
            interval: 1000
        }
    }
});
