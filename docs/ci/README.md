# GitHub Actions CI

GitHub blocks pushing workflow files with OAuth tokens that lack the
`workflow` scope. When you are ready to enable CI on GitHub:

```bash
mkdir -p .github/workflows
cp docs/ci/github-actions.yml .github/workflows/ci.yml
git add .github/workflows/ci.yml && git commit -m "ci: enable GitHub Actions"
git push
```

Or refresh gh with the scope: `gh auth refresh -h github.com -s workflow`.
