module.exports = {
  apps: [
    {
      name: 'vincular-catalogo-vps',
      script: 'server.js',
      instances: 'max',
      exec_mode: 'cluster',
      autorestart: true,
      watch: false,
      max_memory_restart: '1500M',
      env: {
        NODE_ENV: 'production',
        PORT: 3333
      }
    }
  ]
};
