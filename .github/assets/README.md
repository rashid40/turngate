# README diagrams

The `.png` files are rendered from the `.mmd` Mermaid sources here, because the
GitHub mobile app and Marketplace don't render Mermaid. After editing a `.mmd`:

```bash
npx -p @mermaid-js/mermaid-cli mmdc -i how-it-works.mmd -o how-it-works.png -b white -s 2
npx -p @mermaid-js/mermaid-cli mmdc -i how-it-decides.mmd -o how-it-decides.png -b white -s 2
```
