# README diagrams

The `.png` file is rendered from the `.mmd` Mermaid source here, because the
GitHub mobile app and Marketplace don't render Mermaid. After editing a `.mmd`:

```bash
npx -p @mermaid-js/mermaid-cli mmdc -i how-it-works.mmd -o how-it-works.png -b white -s 2
```
