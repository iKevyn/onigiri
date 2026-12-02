-- Interesse do lead lido pela IA na última sugestão (baixo|medio|alto). Alimenta o ícone quente/morno/frio.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS interest TEXT;
