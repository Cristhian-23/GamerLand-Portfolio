# Run the portfolio demo in a container

Build from the repository root with `docker build -t gamerland-portfolio .`. Run the image on localhost with a local data volume and a unique demo password:

```sh
docker run --rm -p 127.0.0.1:3001:3001 \
  -e ADMIN_PASSWORD=replace-with-a-local-demo-password \
  -e PUBLIC_URL=http://localhost:3001 \
  -v gamerland-demo-data:/app/data gamerland-portfolio
```

Visit `/` for the customer portal, `/admin` for the workshop, and `/api/health` for the health check. The one-process SQLite setup is for local evaluation. Use fictional records and keep the volume outside Git.
