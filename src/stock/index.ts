import type { Config } from '../config.js';
import { CommandStockProvider } from './command.js';
import { CsvStockProvider } from './csv.js';
import type { StockProvider } from './provider.js';

export function createStockProvider(cfg: Config): StockProvider {
  if (cfg.stock.provider === 'command') return new CommandStockProvider(cfg.stock.command!, cfg.stock.commandArgs);
  return new CsvStockProvider(cfg.stock.csvPath);
}
