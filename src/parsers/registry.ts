import type { ICampusParser } from './base';
import { MockCampusParser } from './mock';
import { Tongji1SystemParser } from './tongji1';

/**
 * 端侧校园解析器注册中心 (ParserRegistry)
 * 单例模式管理所有教务数据解析器：
 * - 生产/发布环境默认并仅激活真实教务解析器 (Tongji1SystemParser)，绝不指向 Mock；
 * - MockCampusParser 仅在开发环境 (import.meta.env.DEV) 注册以供本地调试与自动化测试。
 */
export class ParserRegistry {
  private static instance: ParserRegistry;
  private parsers: Map<string, ICampusParser> = new Map();
  private activeParserId: string = 'tongji-1-parser';

  private constructor() {
    // 默认注册并激活同济 1.tongji.edu.cn 真实教务系统解析器
    const tongji1Parser = new Tongji1SystemParser();
    this.registerParser(tongji1Parser, true);

    // 仅在开发模式下注册 Mock 解析器，release 构建通过死代码消除自动剥离
    if (import.meta.env.DEV) {
      const mockParser = new MockCampusParser();
      this.registerParser(mockParser, false);
    }
  }

  /**
   * 获取单例实例
   */
  public static getInstance(): ParserRegistry {
    if (!ParserRegistry.instance) {
      ParserRegistry.instance = new ParserRegistry();
    }
    return ParserRegistry.instance;
  }

  /**
   * 注册解析器
   * @param parser 解析器实例
   * @param asActive 是否立即设为默认激活解析器
   */
  public registerParser(parser: ICampusParser, asActive: boolean = false): void {
    this.parsers.set(parser.id, parser);
    if (asActive || this.parsers.size === 1) {
      this.activeParserId = parser.id;
    }
  }

  /**
   * 获取当前激活的解析器
   */
  public getActiveParser(): ICampusParser {
    const active = this.parsers.get(this.activeParserId);
    if (!active) {
      // 降级保护：始终优先回退至真实教务解析器，绝不在 release 中回退至 Mock
      const tongji1 = this.parsers.get('tongji-1-parser');
      if (tongji1) return tongji1;
      const fallback = new Tongji1SystemParser();
      this.registerParser(fallback, true);
      return fallback;
    }
    return active;
  }

  /**
   * 切换当前激活的解析器
   * @param parserId 解析器 ID
   */
  public setActiveParser(parserId: string): boolean {
    if (this.parsers.has(parserId)) {
      this.activeParserId = parserId;
      return true;
    }
    console.warn(`[ParserRegistry] 无法切换至未注册的解析器: ${parserId}`);
    return false;
  }

  /**
   * 根据 ID 获取解析器
   */
  public getParser(parserId: string): ICampusParser | undefined {
    return this.parsers.get(parserId);
  }

  /**
   * 获取所有已注册的解析器列表
   */
  public getAvailableParsers(): ICampusParser[] {
    return Array.from(this.parsers.values());
  }

  /**
   * 获取当前激活解析器的 ID
   */
  public getActiveParserId(): string {
    return this.activeParserId;
  }
}

/** 全局单例导出 */
export const parserRegistry = ParserRegistry.getInstance();
