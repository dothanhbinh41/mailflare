module.exports = {
    apps: [
        {
            name: "mailflare",
            cwd: "/var/www/mailflare",
            script: "dist/server.mjs",

            node_args: "--env-file=/var/www/mailflare/.env",

            instances: 1,
            exec_mode: "fork",
            autorestart: true,
            watch: false,

            env: {
                NODE_ENV: "production",
                MAILFLARE_RUNTIME: "node"
            }
        }
    ]
};