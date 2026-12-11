/**
 * @agent-platform/shared 包入口。
 *
 * 对外只暴露两部分：
 * - {types}：纯领域模型（DTO），前后端共享；
 * - {protocol}：WS 协议的请求 schema、类型与事件枚举定义。
 *
 * 任何新跨端类型都应加在这里，core 与 desktop 都从本包导入，避免各自定义漂移。
 */
export * from "./types";
export * from "./protocol";