## Summary
<!-- Briefly describe what this PR changes and why. -->

## Type of Change
- [ ] Bug fix
- [ ] New feature
- [ ] Performance / latency improvement
- [ ] Security hardening
- [ ] Documentation / repository maintenance

## Testing
<!-- List exact commands run and results observed. -->
- [ ] `python -m compileall -q backend`
- [ ] `node --check app/main.js app/preload.js app/setup-assets.js app/renderer/*.js`
- [ ] Docker sandbox smoke test (if `docker/` or `docker_sandbox.py` changed)
- [ ] Live `/api/evals` / UI audit (if runtime behavior changed)

## Privacy & Security Checklist
- [ ] No secrets, tokens, `.env`, `jarvis_config.json`, `data/`, `*.db*`, or `*.log` files included
- [ ] Outbound HTTP fetches use `validate_public_fetch_url` or an explicit allowlist
- [ ] Electron CSP and sandbox flags remain strict
- [ ] `README.md` / `CHANGELOG.md` updated if user-facing behavior changed
