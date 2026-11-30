# Homeboard Agent Notes

## Connecting to the Raspberry Pi

To connect to the Raspberry Pi, use:

```bash
ssh homeboard
```

## Deploying Updates to the Pi

The repository lives at `~/homeboard` on the Pi and runs under `homeboard.service`:

```bash
ssh homeboard 'cd ~/homeboard && git pull --ff-only origin main && npm run build && sudo systemctl restart homeboard.service'
```
