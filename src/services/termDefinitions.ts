import type { GlossaryEntry } from '../types/paper';
import { ACADEMIC_RUBY_LEXICON } from './termRuby';

export type TermDomain = 'nlp' | 'cv' | 'physics' | 'pharma' | 'econ' | 'ee_power' | 'math' | 'general';

export interface TermDefinitionRecord {
  id: string;
  zh: string;
  en: string;
  domain: TermDomain;
  summaryZh: string;
  summaryEn?: string;
  intuitionZh?: string;
  intuitionEn?: string;
  formulaHint?: string;
  aliases?: readonly string[];
  isSymbol?: boolean;
}

export type TermDisplayStyle = 'ruby' | 'underline' | 'none';
export type TermDisplayMode = 'smart' | 'underline' | 'all' | 'off';

export interface ResolveTermDisplayStyleParams {
  baseZh: string;
  enRuby?: string;
  mode: TermDisplayMode;
  isHeading?: boolean;
}

export interface TermLookupQuery {
  termId?: string;
  zh?: string;
  en?: string;
  symbol?: string;
  glossaryEntry?: GlossaryEntry;
}

interface AcademicDefinitionPayload {
  summaryZh: string;
  summaryEn?: string;
  intuitionZh: string;
  intuitionEn?: string;
  formulaHint?: string;
  aliases?: readonly string[];
}

/**
 * Curated offline Chinese explanations for 100% of `ACADEMIC_RUBY_LEXICON` entries,
 * keyed by exact `entry.id`.
 */
const ACADEMIC_DEFINITION_PAYLOADS: Readonly<Record<string, AcademicDefinitionPayload>> = {
  // ---------------- NLP / Transformer (48) ----------------
  token: {
    summaryZh: '文本经分词后输入模型的最小离散符号单元，可以对应一个词、子词片段、字符或标点。',
    intuitionZh: '大语言模型的上下文长度、吞吐量与计费均以词元数为基本计量单位。',
  },
  tokenization: {
    summaryZh: '将原始连续文本切分为词元序列并映射为词表整数索引的预处理过程。',
    intuitionZh: '决定模型如何拆分生僻词、数字与多语种字符，直接影响序列长度与表示效率。',
  },
  subword: {
    summaryZh: '介于整词与单字符之间的切分粒度（如 BPE、WordPiece、SentencePiece），用于拆分低频词或复合词。',
    intuitionZh: '既控制词表规模又避免未登录词（OOV），让模型能通过词根词缀泛化生词。',
  },
  'scaled-dot-product-attention': {
    summaryZh: '用查询与键的点积除以 √d_k 后再经 softmax 归一化，对值向量加权求和的核心注意力计算形式。',
    intuitionZh: '除以 √d_k 可防止高维点积方差过大把 softmax 推入梯度近零的饱和区。',
    formulaHint: 'Attention(Q, K, V) = softmax(Q Kᵀ / √d_k) V',
  },
  'dot-product-attention': {
    summaryZh: '直接以查询向量与键向量的内积作为相关性打分函数的注意力机制，不含缩放系数。',
    intuitionZh: '可转化为高度优化的矩阵乘法，但在维度 d_k 较大时容易出现数值饱和。',
    formulaHint: 'score(q, k) = qᵀ k',
  },
  'additive-attention': {
    summaryZh: '由 Bahdanau 等提出，使用含单隐藏层的前馈网络计算查询与键兼容分数的注意力机制。',
    intuitionZh: '在低维情况下与点积注意力效果相近，但无法直接用单次矩阵乘法批处理，速度较慢。',
    formulaHint: 'score(q, k) = vᵀ tanh(W_q q + W_k k)',
  },
  'multi-head-attention': {
    summaryZh: '将 Q、K、V 线性投影到 h 个低维表示子空间，并行执行注意力计算后再拼接输出线性映射的模块。',
    intuitionZh: '让模型在同一位置同时关注句法依存、指代消解、局部搭配等不同维度的语义关系。',
    formulaHint: 'MultiHead(Q,K,V) = Concat(head₁,…,head_h) W^O',
  },
  'self-attention': {
    summaryZh: '查询、键、值均来自同一序列的注意力机制，用于在序列内部任意两位置之间建立直接关联。',
    intuitionZh: '任意两个词元之间的交互路径长度均为 O(1)，彻底摆脱循环结构的时间步串行瓶颈。',
  },
  'cross-attention': {
    summaryZh: '查询来自目标序列（如解码器）、键和值来自源序列（如编码器或另一模态）的注意力交互机制。',
    intuitionZh: '在翻译与多模态生成中充当桥梁，决定生成当前词元时应聚焦源输入的哪些区域。',
  },
  attention: {
    summaryZh: '根据查询与一组键的相似度动态分配权重，并对对应值进行加权聚合的神经网络计算范式。',
    intuitionZh: '突破固定长度上下文向量瓶颈，使模型按需检索输入中最相关的信息片段。',
  },
  'attention-weight': {
    summaryZh: '经 softmax 归一化后非负且和为 1 的系数，量化目标位置对各源位置的关注强度。',
    intuitionZh: '常被可视化为热力图，用于分析模型学到的对齐关系或长程依赖模式。',
    formulaHint: 'α_ij = exp(e_ij) / Σ_m exp(e_im)',
  },
  'feed-forward-network': {
    summaryZh: '在 Transformer 每层注意力之后独立作用于每个位置的两层全连接非线性变换模块。',
    intuitionZh: '注意力负责跨位置信息混合，前馈网络负责单位置的特征升维变换与知识存储。',
    formulaHint: 'FFN(x) = max(0, x W₁ + b₁) W₂ + b₂',
  },
  'positional-encoding': {
    summaryZh: '通过正弦余弦函数或可学习向量向无序的自注意力输入注入词元绝对或相对位置信息的编码。',
    intuitionZh: '自注意力本身对输入置换不变，缺少位置编码模型就无法区分“猫追狗”与“狗追猫”。',
    formulaHint: 'PE_(pos,2i) = sin(pos / 10000^(2i/d_model))',
  },
  'layer-normalization': {
    summaryZh: '在单个样本的特征维度上计算均值与方差进行标准化，并施加可学习缩放与平移的归一化层。',
    intuitionZh: '不依赖批量大小，天然适配变长序列与自回归推理，是稳定深层 Transformer 训练的关键。',
    formulaHint: 'LN(x) = γ ⊙ (x - μ) / √(σ² + ε) + β',
  },
  'residual-connection': {
    summaryZh: '将子层输入直接加到其输出上的跨层恒等路径，常见于 Transformer 与 ResNet 架构。',
    intuitionZh: '为反向传播提供无衰减的梯度高速公路，并允许深层网络逐步微调既有特征。',
    formulaHint: 'y = LayerNorm(x + Sublayer(x))',
  },
  encoder: {
    summaryZh: '将输入序列（或图像、信号）映射为富含上下文语义的连续隐藏表征序列的神经网络模块。',
    intuitionZh: '通常使用双向自注意力，使每个位置都能同时看到全文前后文信息。',
  },
  decoder: {
    summaryZh: '基于已有上下文表征与历史已生成前缀，逐步预测下一个目标词元概率分布的生成模块。',
    intuitionZh: '配合因果掩码防止信息泄漏，是机器翻译与现代自回归大语言模型的核心骨架。',
  },
  embedding: {
    summaryZh: '将离散符号（如词元 ID、类别标签）映射为低维稠密连续实数向量的参数化查找表或映射层。',
    intuitionZh: '把语义相近的对象安置在向量空间的邻近区域，使神经网络能用几何运算刻画语义关系。',
  },
  'vanishing-gradient': {
    summaryZh: '深度网络反向传播中梯度经多层链式连乘后指数级衰减趋近于零，导致浅层参数几乎无法更新的现象。',
    intuitionZh: '残差连接、归一化层、门控循环单元与 ReLU 激活函数都是为了缓解这一根本难题。',
  },
  gradient: {
    summaryZh: '标量损失函数对模型各可训练参数的偏导数向量，指向函数值增长最快的方向。',
    intuitionZh: '训练过程沿负梯度方向迭代更新权重，是所有基于一阶优化深度学习算法的驱动力。',
    formulaHint: 'θ ← θ - η ∇_θ L(θ)',
  },
  'query-vector': {
    summaryZh: '注意力机制中由当前需要聚合信息的位置经线性投影得到的检索向量，用于与各键向量做匹配。',
    intuitionZh: '类比数据库或搜索引擎里的“提问词”，决定了当前位置想要寻找什么类型的上下文特征。',
    formulaHint: 'q_i = x_i W^Q',
  },
  'key-vector': {
    summaryZh: '注意力机制中由候选上下文位置投影生成的索引向量，与查询向量计算内积以确定相关性权重。',
    intuitionZh: '类比文档的“标签或标题”，用于响应查询向量并宣告自身携带哪类信息。',
    formulaHint: 'k_j = x_j W^K',
  },
  'value-vector': {
    summaryZh: '注意力机制中承载候选位置实际内容信息的特征向量，最终按注意力权重加权求和形成输出。',
    intuitionZh: '类比检索命中后的“正文内容”，决定被选中后向目标位置传递的具体语义信息。',
    formulaHint: 'v_j = x_j W^V',
  },
  'key-value': {
    summaryZh: '注意力计算中成对绑定的索引（键）与内容（值）存储结构，推理时常缓存在 KV Cache 中复用。',
    intuitionZh: '把“匹配依据”与“传递内容”解耦，使模型既能灵活寻址又能高效缓存历史状态。',
  },
  query: {
    summaryZh: '注意力函数中代表当前待更新位置检索意图的输入项（向量或矩阵 Q）。',
    intuitionZh: '查询主动发起匹配，决定从哪些键值对中提取信息来丰富当前表示。',
  },
  key: {
    summaryZh: '注意力函数中与查询计算兼容度的寻址标识项（向量或矩阵 K）。',
    intuitionZh: '键不直接进入输出加权和，而是专门负责计算每个候选位置应获多大权重。',
  },
  value: {
    summaryZh: '注意力函数中被注意力权重加权汇总以生成新表征的内容项（向量或矩阵 V）。',
    intuitionZh: '权重分布确定后，最终输出本质上是所有值向量的凸组合。',
  },
  weight: {
    summaryZh: '神经网络线性变换中的可学习数值系数，或在加权平均中衡量各输入贡献大小的标量因子。',
    intuitionZh: '模型从数据中学到的全部知识最终都编码在数以百万乃至千亿计的权重参数里。',
  },
  softmax: {
    summaryZh: '将任意实数向量（logits）指数化并归一化为各项非负且总和为 1 的离散概率分布的函数。',
    intuitionZh: '既用于多分类输出层给出类别概率，也用于注意力机制把相关性打分转为加权系数。',
    formulaHint: 'softmax(z)_i = exp(z_i) / Σ_j exp(z_j)',
  },
  'beam-search': {
    summaryZh: '序列解码时的启发式图搜索算法，在每一步仅保留累积对数概率最高的 k（束宽）条候选前缀。',
    intuitionZh: '在贪心解码与穷举搜索之间取得折中，广泛用于机器翻译以寻找全局更优译文。',
  },
  dropout: {
    summaryZh: '训练期间以设定概率随机将部分神经元激活置零并按比例放大其余激活的正则化技术。',
    intuitionZh: '迫使网络不依赖单一脆弱特征路径，等价于隐式集成大量共享权重的子网络以抑制过拟合。',
  },
  perplexity: {
    summaryZh: '语言模型在测试集上平均负对数似然的指数值，衡量模型预测下一个词元时的不确定性。',
    intuitionZh: '数值越低说明语言模型越“不困惑”；困惑度为 k 可直观理解为每步平均在 k 个等概候选词中犹豫。',
    formulaHint: 'PPL = exp( - (1/N) Σ log p(w_t | w_<t) )',
  },
  throughput: {
    summaryZh: '系统在单位时间内完成的样本数、词元数或请求数（如 tokens/s），刻画整体处理能力。',
    intuitionZh: '与单次请求的延迟（latency）互补，批处理常以提高吞吐量为目标来摊薄硬件算力开销。',
  },
  'fine-tuning': {
    summaryZh: '在通用预训练权重基础上，使用特定下游任务或领域标注数据进行进一步梯度更新的适配过程。',
    intuitionZh: '相比从头训练只需极少数据与算力，就能把通用基础模型迁移到具体应用场景。',
  },
  inference: {
    summaryZh: '模型参数固定后，对新输入执行前向计算以产出预测分类、概率或生成文本的部署阶段。',
    intuitionZh: '无需反向传播保存激活图，工程优化重点在于低延迟、高吞吐与显存占用控制。',
  },
  'pre-training': {
    summaryZh: '在大规模无标注或弱标注语料上通过自监督目标（如预测下一词元）学习通用表征的第一阶段训练。',
    intuitionZh: '赋予基础模型世界知识与通用推理底座，是后续微调与少样本泛化的前提。',
  },
  'hidden-layer': {
    summaryZh: '位于神经网络输入层与输出层之间的中间计算层，逐层提取从局部模式到高层语义的抽象特征。',
    intuitionZh: '隐藏层宽度决定单层表征容量，深度决定特征组合的层级抽象能力。',
  },
  'matrix-multiplication': {
    summaryZh: '将两个矩阵按行与列内积组合为新矩阵的核心线性代数运算，是深度学习最主要的计算原语。',
    intuitionZh: '现代 GPU/TPU 张量核高度针对稠密矩阵乘法优化，因此算法常优先改写为 GEMM 形式提速。',
  },
  warmup: {
    summaryZh: '训练初期先将学习率从接近 0 线性或平滑递增至目标峰值，再进入常规衰减阶段的学习率调度策略。',
    intuitionZh: '避免参数刚随机初始化时梯度方差剧烈波动导致优化发散或注意力坍缩。',
  },
  'scaling-factor': {
    summaryZh: '用于调整向量、点积或梯度数值量级的乘除系数，如缩放点积注意力中的 1/√d_k。',
    intuitionZh: '让中间激活值与梯度的方差维持在健康区间，避免数值溢出或非线性饱和。',
  },
  'compatibility-function': {
    summaryZh: '衡量注意力机制中给定查询向量与键向量匹配程度的双变量标量打分函数。',
    intuitionZh: '点积、缩放点积与加性前馈网络都是兼容性函数的不同具体实现。',
  },
  'sequence-transduction': {
    summaryZh: '将一个可变长度输入序列转换为另一个可变长度输出序列的建模任务（如机器翻译、语音转文字）。',
    intuitionZh: '早期依赖 RNN/LSTM 编解码器，Transformer 通过纯注意力机制重写了这一任务的范式。',
  },
  'auto-regressive': {
    summaryZh: '按顺序逐步生成序列的建模方式，每一步预测当前词元时都将先前已生成的所有词元作为条件输入。',
    intuitionZh: '训练时可借助因果掩码并行计算，但推理时必须逐词元串行生成。',
    formulaHint: 'P(x₁,…,x_T) = Π_t P(x_t | x₁,…,x_{t-1})',
  },
  'label-smoothing': {
    summaryZh: '将独热（one-hot）目标分布中极小比例 ε 的概率质量均匀分摊给其余类别的损失正则化技巧。',
    intuitionZh: '抑制模型输出过度自信的极端 logits，往往轻微升高困惑度却显著改善翻译 BLEU 与校准度。',
    formulaHint: 'q′(k) = (1 - ε) δ_{k,y} + ε / K',
  },
  'constituency-parsing': {
    summaryZh: '将自然语言句子解析为层次化短语结构树（如名词短语 NP、动词短语 VP）的经典句法分析任务。',
    intuitionZh: 'Transformer 原论文借此验证纯注意力架构不仅擅长翻译，在结构化句法任务上也具备强泛化力。',
  },
  'long-range-dependency': {
    summaryZh: '序列中相距较远的词元或事件之间的语义、句法或因果关联（例如跨多句的代词指代）。',
    intuitionZh: '循环网络因逐步传递易遗忘远距信息，而自注意力通过常数路径长度直接捕获长程依赖。',
  },
  recurrence: {
    summaryZh: '沿序列时间步递推维护隐藏状态 h_t = f(h_{t-1}, x_t) 的神经网络机制（如 RNN/LSTM/GRU）。',
    intuitionZh: '步间依赖使其难以在序列维度并行训练，且长序列中信息易受梯度消失或瓶颈压缩影响。',
  },
  masking: {
    summaryZh: '在注意力打分进入 softmax 之前将受限位置（如未来词元或填充符）置为 -∞，使其权重归零的操作。',
    intuitionZh: '解码器依靠因果掩码防止偷看未来答案，批量训练依靠填充掩码忽略无效补零位置。',
  },

  // ---------------- CV / ResNet (26) ----------------
  'residual-network': {
    summaryZh: '由何恺明等提出的深度卷积架构（ResNet），通过堆叠带恒等捷径连接的残差块实现数百至上千层稳定训练。',
    intuitionZh: '证明网络更深并非必然退化，成为计算机视觉乃至整个深度学习时代的里程碑基础骨干。',
  },
  'residual-learning': {
    summaryZh: '不让堆叠非线性层直接拟合目标映射 H(x)，而是改学残差函数 F(x) = H(x) - x 的优化重构思路。',
    intuitionZh: '当最优映射接近恒等变换时，把残差权重推向零远比让多层非线性拟合恒等函数容易得多。',
    formulaHint: 'H(x) = F(x) + x',
  },
  'residual-block': {
    summaryZh: '残差网络的基本构筑单元，由主分支若干卷积-归一化-激活层与跨层直连的捷径分支相加组成。',
    intuitionZh: '常见两层 3×3 基础块（BasicBlock）与三层 1×1-3×3-1×1 瓶颈块（Bottleneck）两种形态。',
  },
  'shortcut-connection': {
    summaryZh: '跳过一层或多层非线性变换、将浅层特征直接向前传递并与深层输出相加的跨层连接路径。',
    intuitionZh: '不引入额外参数或仅在降采样时做线性投影对齐维度，极大改善深层梯度流通性。',
  },
  'identity-mapping': {
    summaryZh: '输出严格等于输入的映射 f(x) = x，是无参数捷径连接所承载的核心数学变换。',
    intuitionZh: '保证加深网络至少不会比浅层网络表达能力更弱，理论上消除了深度增加带来的优化障碍。',
    formulaHint: 'I(x) = x',
  },
  degradation: {
    summaryZh: '普通深层网络在层数继续增加后，训练误差与测试误差反而同时上升的优化困难现象。',
    intuitionZh: '注意退化并非过拟合（过拟合训练误差极低），而是深层网络难以有效优化近似恒等映射所致。',
  },
  'batch-normalization': {
    summaryZh: '按小批量样本统计每个特征通道的均值与方差进行标准化，并施加可学习仿射参数的归一化层。',
    intuitionZh: '显著缓解内部协变量偏移、允许使用更大学习率并带来轻微正则化，是 CNN 训练的标配组件。',
    formulaHint: 'BN(x) = γ (x - μ_B) / √(σ_B² + ε) + β',
  },
  'convolutional-layer': {
    summaryZh: '利用局部共享权重滤波器在空间网格上滑动做互相关运算，以提取边缘、纹理和语义部件的神经网络层。',
    intuitionZh: '局部连接与权值共享赋予其平移等变性与参数高效性，是视觉特征提取的核心引擎。',
  },
  bottleneck: {
    summaryZh: '先用 1×1 卷积压缩通道数、再用 3×3 卷积提取空间特征、最后用 1×1 卷积恢复高维通道的“沙漏”模块。',
    intuitionZh: '大幅削减深层 ResNet（如 ResNet-50/101/152）的参数量与浮点运算量，同时保持表达精度。',
  },
  'feature-map': {
    summaryZh: '卷积核在输入图像或前层输出上扫描响应后生成的二维空间激活网格（多通道组成三维张量）。',
    intuitionZh: '浅层特征图响应边缘与色块，深层特征图逐渐聚焦物体部件与整体语义类别。',
  },
  'receptive-field': {
    summaryZh: '特征图上单个输出神经元能够“看到”并受其影响的原始输入图像局部空间区域大小。',
    intuitionZh: '随着卷积层数叠加、步幅增大或空洞卷积引入，深层感受野不断扩大以捕获全局上下文。',
  },
  pooling: {
    summaryZh: '在特征图局部窗口内执行下采样聚合（如取最大值的最大池化或取均值的平均池化）的空间降维操作。',
    intuitionZh: '减小特征分辨率与计算量、扩大感受野，并对微小空间平移提供一定程度的不变性。',
  },
  ablation: {
    summaryZh: '控制其余条件不变，逐一移除、替换或弱化模型中的特定模块以量化其真实贡献的对照实验方法。',
    intuitionZh: '论文审稿中验证“每个设计点是否真正有效而非碰巧涨点”的黄金证据手段。',
  },
  'image-classification': {
    summaryZh: '为整幅输入图像预测所属离散语义类别标签（如 ImageNet 千类识别）的基础计算机视觉任务。',
    intuitionZh: '常作为预训练视觉骨干网络的基准测试场，学到的特征可广泛迁移至检测与分割任务。',
  },
  'object-detection': {
    summaryZh: '在图像中同时定位所有感兴趣目标的边界框（bounding box）并识别其对应类别的视觉任务。',
    intuitionZh: '比分类更具挑战，需要兼顾高层语义识别与高分辨率空间定位精度（如 COCO 基准）。',
  },
  'semantic-segmentation': {
    summaryZh: '为图像中的每一个像素分配语义类别标签的稠密预测任务，实现像素级场景理解。',
    intuitionZh: '相比目标检测轮廓更精细，但不区分同类别的不同个体实例（区分个体则称实例分割）。',
  },
  generalization: {
    summaryZh: '模型将在训练集上学到的规律成功推广到未见过的新测试数据分布上的能力。',
    intuitionZh: '衡量机器学习实用价值的终极准绳；训练指标高而泛化差通常意味着过拟合或分布偏移。',
  },
  overfitting: {
    summaryZh: '模型过度记忆训练样本中的特异细节或随机噪声，导致训练误差极低而验证/测试性能恶化的现象。',
    intuitionZh: '常通过增加数据多样性、数据增强、权重衰减、Dropout 或早停策略加以抑制。',
  },
  sgd: {
    summaryZh: '每次仅基于单个样本或一个小批量样本估计损失梯度来迭代更新参数的随机梯度下降优化算法。',
    summaryEn:
      'Stochastic Gradient Descent: iterative optimizer that estimates the loss gradient on a single sample or mini-batch per parameter update.',
    intuitionZh: '相比全量梯度计算极大降低每步开销，且小批量梯度噪声有助于跳出尖锐局部极小值。',
    intuitionEn:
      'Much cheaper per step than full-batch gradient descent, and mini-batch gradient noise helps escape sharp local minima.',
    formulaHint: 'θ_{t+1} = θ_t - η ∇ L_B(θ_t)',
  },
  'mini-batch': {
    summaryZh: '单次前向与反向传播中并行处理的一小批训练样本子集，大小介于 1（纯随机）与全数据集之间。',
    intuitionZh: '既能充分利用 GPU 并行矩阵计算，又能提供较稳定且带适度探索噪声的梯度估计。',
  },
  'weight-decay': {
    summaryZh: '在每次参数更新时按比例衰减权重幅值（在标准 SGD 下等价于 L2 范数惩罚）的正则化技术。',
    intuitionZh: '约束模型权重不过度膨胀，促使决策边界更平滑，从而提升泛化稳定性。',
    formulaHint: 'θ_{t+1} = (1 - η λ) θ_t - η ∇ L(θ_t)',
  },
  momentum: {
    summaryZh: '在梯度下降中引入历史梯度指数滑动平均（速度项）以加速一致方向收敛并阻尼震荡的优化技巧。',
    intuitionZh: '类比滚下山坡的重球惯性，能快速穿越狭长峡谷地形并冲过平坦鞍点区域。',
    formulaHint: 'v_t = μ v_{t-1} + ∇ L(θ_t);  θ_{t+1} = θ_t - η v_t',
  },
  'data-augmentation': {
    summaryZh: '在不改变样本语义标签的前提下，通过随机裁剪、翻转、色彩抖动等变换人工扩充训练数据的技术。',
    intuitionZh: '以极低成本教会模型对几何与光照扰动保持不变性，是视觉任务抑制过拟合最有效的手段之一。',
  },
  backpropagation: {
    summaryZh: '基于微积分链式法则，从输出损失逐层向输入端高效计算每个参数偏导数的自动微分算法。',
    intuitionZh: '通过复用前向缓存的中间激活值，使包含亿级参数的深层网络能在线性时间内完成梯度求解。',
  },
  'activation-function': {
    summaryZh: '施加在神经元线性变换输出上的逐元素非线性函数（如 ReLU、GELU、Sigmoid），打破多层线性叠加坍缩。',
    intuitionZh: '没有非线性激活函数，任意多层神经网络都等价于单层线性变换，无法拟合复杂决策边界。',
  },
  stride: {
    summaryZh: '卷积核或池化窗口在输入特征图上每次滑动跨越的像素步长，大于 1 时可直接实现空间下采样。',
    intuitionZh: '增大步幅可成倍缩小特征图尺寸与计算量，常用于替代独立池化层完成分辨率递减。',
  },

  // ---------------- Physics / LIGO (27) ----------------
  'gravitational-wave': {
    summaryZh: '广义相对论预言的由加速大质量天体四极矩变化激发、以光速在时空度规中传播的涟漪扰动。',
    intuitionZh: '引力波经过时会交替拉伸与压缩垂直于传播方向的空间距离，为观测黑洞等暗天体打开全新窗口。',
  },
  'binary-black-hole-merger': {
    summaryZh: '两个相互绕转的黑洞因引力波辐射损失轨道角动量，依次经历旋进、并合与铃宕形成单一黑洞的剧烈过程。',
    intuitionZh: 'LIGO 首次直接探测到的 GW150914 事件即来自约 36 与 29 倍太阳质量的双黑洞并合。',
  },
  interferometer: {
    summaryZh: '将激光分束射入两条正交真空臂、经反射镜返回后利用光波干涉相位差精密测量微弱臂长变化的仪器。',
    intuitionZh: 'LIGO 拥有 4 公里长臂，能分辨比质子直径还小一万倍的相对长度位移（~10⁻²¹ 应变）。',
  },
  strain: {
    summaryZh: '引力波通过探测器时引起的空间相对形变量，定义为臂长变化量与原始臂长之比的无量纲信号 h(t)。',
    intuitionZh: '典型天体引力波到达地球时的应变仅约 10⁻²¹ 量级，是 LIGO 波形图纵轴的核心物理量。',
    formulaHint: 'h(t) = ΔL(t) / L',
  },
  'numerical-relativity': {
    summaryZh: '利用超级计算机离散数值求解爱因斯坦非线性偏微分场方程，以模拟强引力场极端天体演化的学科。',
    intuitionZh: '在双黑洞临近碰撞的强场强非线性阶段解析近似失效，必须靠数值相对论生成精确波形模板。',
  },
  'general-relativity': {
    summaryZh: '爱因斯坦提出的引力几何理论，将引力描述为物质与能量分布引起的四维时空弯曲而非超距力。',
    intuitionZh: '其场方程直接预言了黑洞、引力透镜、时空拖拽以及引力波的存在与传播性质。',
    formulaHint: 'G_μν = (8πG / c⁴) T_μν',
  },
  'matched-filtering': {
    summaryZh: '在已知噪声功率谱的背景下，将观测数据与理论波形模板库做加权互相关以最大化信噪比的信号检测方法。',
    intuitionZh: '能把深埋在仪器噪声之下的微弱引力波信号“捞”出来，是引力波搜索与参数估计的基石。',
  },
  'false-alarm-rate': {
    summaryZh: '在纯背景噪声（无真实天体信号）假设下，统计量偶然达到或超过当前候选事件显著性的单位时间频次。',
    intuitionZh: '误报率越低（如每数万年不足一次），表明该探测事件由随机噪声伪造的可能性越微乎其微。',
  },
  snr: {
    summaryZh: '衡量目标信号强度相对于背景噪声起伏水平的无量纲比值（信噪比），决定信号可探测性与测量精度。',
    summaryEn:
      'Signal-to-Noise Ratio: dimensionless ratio comparing target signal strength against background noise level, governing detectability and measurement precision.',
    intuitionZh: '在引力波探测中，多台探测器联合网络信噪比越高，意味着发现置信度与源参数反演精度越高。',
    intuitionEn:
      'Higher combined matched-filter SNR across detectors directly raises detection confidence and parameter estimation precision.',
  },
  spectrogram: {
    summaryZh: '以时间为横轴、频率为纵轴、颜色深浅表示信号能量密度的二维时频联合演化可视化图像。',
    intuitionZh: '双黑洞并合在频谱图上呈现标志性的向上弯曲“啁啾”亮带，直观展示频率与振幅同步攀升。',
  },
  'chirp-mass': {
    summaryZh: '决定双致密星旋进阶段引力波频率演化速率的主导等效质量组合，可由波形相位演进被极高精度测定。',
    intuitionZh: '相比单个黑洞质量，引力波旋进相位对啁啾质量最为敏感，因此论文常率先高精度给出该参数。',
    formulaHint: 'M_c = (m₁ m₂)^(3/5) / (m₁ + m₂)^(1/5)',
  },
  'luminosity-distance': {
    summaryZh: '由天体固有辐射强度（或引力波本征振幅）与地球观测通量之比反推得到的宇宙学距离度量。',
    intuitionZh: '双星引力波被称为“标准汽笛”，可直接由振幅与倾斜角反演光度距离而不依赖宇宙距离阶梯。',
  },
  redshift: {
    summaryZh: '因宇宙膨胀或相对退行运动导致电磁波或引力波观测波长拉长、频率降低的物理效应 z。',
    intuitionZh: '引力波探测器直接测得的是红移质量 (1+z)m，须结合光度距离与宇宙学模型折算为源静止系质量。',
    formulaHint: '1 + z = λ_obs / λ_emit',
  },
  'thermal-noise': {
    summaryZh: '反射镜镀膜、基底及悬丝在有限温度下由分子布朗运动与内耗散引起的随机热力学涨落噪声。',
    intuitionZh: '通常主导 LIGO 在约 40–200 Hz 最灵敏中频段的噪声本底，制约探测器观测深空的能力。',
  },
  'quantum-noise': {
    summaryZh: '源于激光光子离散性与海森堡不确定性原理的量子力学测量极限噪声，包含散粒噪声与辐射压噪声。',
    intuitionZh: '高频受光子计数散粒噪声限制、低频受辐射压噪声限制，现代探测器常借压缩光技术突破此极限。',
  },
  'shot-noise': {
    summaryZh: '由于光子到达光电探测器的离散泊松统计涨落产生的白噪声，在高频段限制激光干涉仪的相位灵敏度。',
    intuitionZh: '提高干涉臂内循环激光功率可按 √P 比例压低散粒噪声，但同时会增大低频辐射压噪声。',
  },
  'seismic-noise': {
    summaryZh: '由地壳微震、海浪拍岸、风荷载及人类交通活动传递至光学平台的低频地面机械振动噪声。',
    intuitionZh: '主导 10–30 Hz 以下的极低频噪声墙，需依赖多级单摆主动隔震系统衰减十余个数量级。',
  },
  'fabry-perot-cavity': {
    summaryZh: '由两面高反射率平行镜面构成的光学谐振腔，使激光束在两镜间往返反射数百次以等效延长干涉臂长。',
    intuitionZh: '在不真的修建数百公里真空隧道的前提下，大幅累积引力波相位偏移并提升灵敏度。',
  },
  'event-horizon': {
    summaryZh: '黑洞周围的时空单向因果边界，一旦物质或光线越过该界面便无法逃逸至外部宇宙。',
    intuitionZh: '在广义相对论中，双黑洞并合后形成的新事件视界总面积必然大于或等于原两黑洞视界面积之和。',
  },
  ringdown: {
    summaryZh: '双黑洞并合形成扭曲的新生黑洞后，通过发射频率固定、振幅指数衰减的准简正模引力波迅速趋于静止的末期阶段。',
    intuitionZh: '类似被敲响的铜钟余音渐息，铃宕频率与阻尼时间仅取决于最终黑洞的质量与自旋（无毛定理）。',
  },
  inspiral: {
    summaryZh: '双致密天体因持续辐射引力波消耗轨道能量而轨道半径不断收缩、绕转频率与振幅逐渐加快的早期阶段。',
    intuitionZh: '持续时间最长、周期数最多，其波形可用后牛顿近似高精度刻画并精确锁定啁啾质量。',
  },
  polarization: {
    summaryZh: '描述引力波在垂直于传播方向平面内拉伸与压缩空间朝向的几何模式，广义相对论预言有“+”与“×”两种张量偏振。',
    intuitionZh: '单台 L 形干涉仪对不同偏振存在方向响应盲区，需要多台不同朝向的全球探测器联合定位。',
  },
  waveform: {
    summaryZh: '物理信号振幅随时间（或频率）演化的完整函数曲线，在引力波物理中特指应变 h(t) 的演化形态。',
    intuitionZh: '将观测波形与理论模板比对，即可反演出天体质量、自旋、倾角与距离等物理参数。',
  },
  detector: {
    summaryZh: '将微弱物理场扰动（如时空应变、光子或粒子撞击）转换为可记录电信号的实验观测装置。',
    intuitionZh: 'LIGO 汉福德（H1）与利文斯顿（L1）两台相距三千公里的探测器同步符合探测，是排除局地干扰的关键。',
  },
  'solar-mass': {
    summaryZh: '天体物理学常用质量基准单位（符号 M_⊙），约等于 1.9885 × 10³⁰ 千克，即太阳的总质量。',
    intuitionZh: '恒星级黑洞通常在数倍至数十倍太阳质量，而星系中心超大质量黑洞可达数百万至数十亿太阳质量。',
    formulaHint: '1 M_⊙ ≈ 1.9885 × 10³⁰ kg',
  },
  'black-hole': {
    summaryZh: '时空曲率极端弯曲、以致逃逸速度超过光速并被事件视界包裹的致密天体。',
    intuitionZh: '天体物理黑洞仅由质量与自旋两个宏观参数完全刻画，双黑洞并合是宇宙中最猛烈的能量释放事件。',
  },
  quadrupole: {
    summaryZh: '刻画质量或电荷分布非球对称扁长程度的二阶多极矩张量；加速变化的质量四极矩是引力波辐射的最低阶来源。',
    intuitionZh: '因质心守恒与动量守恒，引力不存在偶极辐射，故旋转不对称的双星系统是最主要的四极引力波源。',
  },

  // ---------------- Bio / Pharma / Topological-PK (23) ----------------
  pharmacokinetics: {
    summaryZh: '研究药物在机体内吸收、分布、代谢与排泄（ADME）动态过程及血药浓度随时间变化规律的学科（PK）。',
    intuitionZh: '简言之即“机体对药物做了什么”，为确定给药剂量、频次与个体化用药提供定量依据。',
  },
  pharmacodynamics: {
    summaryZh: '研究药物浓度与靶点结合后所产生生化效应、治疗疗效及毒副反应之间量效关系的学科（PD）。',
    intuitionZh: '简言之即“药物对机体做了什么”，常与药代动力学耦合为 PK/PD 模型评估临床获益与风险。',
  },
  'persistent-homology': {
    summaryZh: '在不断增大尺度阈值的滤波过程中，追踪点云或数据空间中连通分支、环洞与空腔等拓扑结构诞生与消亡的代数方法。',
    intuitionZh: '生命周期（持久度）长的拓扑特征代表真实结构，转瞬即逝的则对应测量噪声。',
  },
  'topological-data-analysis': {
    summaryZh: '运用代数拓扑（尤其是持续同调）从高维、含噪、非线性复杂数据中提取坐标无关形状特征的方法体系（TDA）。',
    intuitionZh: '对连续形变、重参数化与噪声具备稳健性，擅长捕捉传统均值/方差指标漏掉的周期环路与分支结构。',
  },
  'delay-embedding': {
    summaryZh: '依据 Takens 嵌入定理，利用单变量时间序列的多个等间隔滞后观测值重构高维动力系统相空间轨迹的方法。',
    intuitionZh: '即使只测得单一血药浓度曲线，延迟嵌入也能把隐藏的多房室循环振荡“展开”成可辨识的几何环。',
    formulaHint: 'x(t) ↦ (x(t), x(t+τ), …, x(t+(m-1)τ))',
  },
  'enterohepatic-circulation': {
    summaryZh: '部分经肝脏排入胆汁的药物随胆汁进入肠道后，经重吸收再次经门静脉回流入体循环的生理回流现象（EHC）。',
    intuitionZh: '常在血药浓度-时间曲线上形成特征性的“双峰”或多峰重吸收波动，显著延长药物滞留时间。',
  },
  'plasma-concentration': {
    summaryZh: '单位体积血浆中所含活性药物的质量或摩尔浓度，是监测药物体内暴露量与调控给药窗的核心观测指标。',
    intuitionZh: '需维持在最低有效浓度之上、最低中毒浓度之下，其时间曲线是所有 PK 建模的直接输入数据。',
  },
  'compartmental-model': {
    summaryZh: '将人体抽象为一个或多个内部混合均匀的虚拟“房室”（如中央室血液与周边组织室），用常微分方程组描述药物转运的经典 PK 模型。',
    intuitionZh: '参数具有清晰生理与清除含义，广泛用于拟合药物在体内的指数衰减与分布平衡过程。',
  },
  bioavailability: {
    summaryZh: '非静脉给药后，活性药物以原型到达体循环的相对比例（吸收程度）及其进入循环的速率（符号 F）。',
    intuitionZh: '静脉注射的生物利用度定义为 100%；口服药物受肠道吸收与肝脏首过效应影响往往低于 100%。',
    formulaHint: 'F = (AUC_oral / Dose_oral) / (AUC_iv / Dose_iv)',
  },
  clearance: {
    summaryZh: '单位时间内机体（主要为肝肾）能够完全清除其中所含药物的血浆容积（如 L/h），衡量药物消除效率。',
    intuitionZh: '决定连续给药时的稳态平均血药浓度，是临床调整维持剂量的核心药代参数。',
    formulaHint: 'CL = Rate_elim / C_p',
  },
  'half-life': {
    summaryZh: '体内血药浓度（或放射性核素数量）因消除或衰减下降至初始值一半所需的时间（t₁/₂）。',
    intuitionZh: '在线性一级消除模型中，经过约 4–5 个半衰期后药物即基本达到稳态或基本从体内清除。',
    formulaHint: 't_{1/2} = ln(2) / k_e',
  },
  'phase-space': {
    summaryZh: '以动力系统的全部独立状态变量为坐标轴构建的多维几何空间，空间中每一点唯一对应系统某一瞬时状态。',
    intuitionZh: '系统随时间的演化在相空间中绘出一条轨线，周期振荡对应闭合环路，稳态平衡对应定点。',
  },
  'topological-feature': {
    summaryZh: '在连续拉伸、弯曲但不撕裂或粘合的变换下保持不变的几何形态属性，如连通片数、一维环圈与高维空腔。',
    intuitionZh: '在拓扑药代分析中，持续存在的一维环路特征可定量指征肠肝循环引起的振荡动力学行为。',
  },
  'betti-number': {
    summaryZh: '代数拓扑中计量拓扑空间各维度独立“洞”数量的非负整数不变量：β₀ 为连通分量数，β₁ 为一维环数，β₂ 为二维空腔数。',
    intuitionZh: '为形状提供了最凝练的离散指纹，常随尺度变化绘制成 Betti 曲线以比较不同数据分布。',
  },
  'persistence-diagram': {
    summaryZh: '将持续同调识别出的每个拓扑特征以（诞生尺度, 消亡尺度）点对绘于二维平面的汇总表示图。',
    intuitionZh: '离对角线 y = x 越远的点生命周期越长，代表越稳健的宏观结构；紧贴对角线的点通常为微弱噪声。',
  },
  'connected-component': {
    summaryZh: '图论或拓扑空间中任意两点间均存在路径相连的极大连通子集，对应零维同调群（H₀）与第零贝蒂数 β₀。',
    intuitionZh: '在数据聚类分析中，连通分量的合并过程直接反映了样本簇的层次聚集结构。',
  },
  'bottleneck-distance': {
    summaryZh: '两幅持续图之间所有点对最优双射匹配中最大单点 L∞ 偏移距离，用于量化两个拓扑摘要的最坏差异。',
    intuitionZh: '满足著名的稳定性定理：原始数据微小扰动只会引起持续图瓶颈距离的有界微小变化。',
    formulaHint: 'd_B(D₁, D₂) = inf_γ sup_{x∈D₁} ‖x - γ(x)‖_∞',
  },
  'wasserstein-distance': {
    summaryZh: '源自最优传输理论的分布（或持续图）间距离，度量将一个概率分布“搬运”变换为另一个所需的最小总代价。',
    intuitionZh: '相比瓶颈距离仅看最大单点偏差，Wasserstein 距离综合计入所有拓扑特征点的细微变化，对局部差异更敏感。',
  },
  'noise-gradient': {
    summaryZh: '实验设计或数值仿真中按递增梯度系统性改变观测噪声水平，以检验算法稳健性边界的测试维度。',
    intuitionZh: '在药代 TDA 研究中，用来评估持续同调特征在何种测量误差强度下仍能可靠区分循环机制。',
  },
  'sampling-density': {
    summaryZh: '在给定时间窗口或空间区域内采集观测数据点的频密程度，直接影响高频动态与局部几何结构的还原精度。',
    intuitionZh: '采样密度过低会导致相空间点云稀疏断裂，从而削弱一维环洞拓扑信号的持久度。',
  },
  'sparse-sampling': {
    summaryZh: '临床试验中因伦理或采血次数受限，仅在少数离散时间点采集患者血样观测浓度的现实数据形态。',
    intuitionZh: '检验药代动力学或 TDA 算法能否脱离理想密集采样、在真实稀疏临床数据中保持有效性的关键挑战。',
  },
  attractor: {
    summaryZh: '耗散动力系统在相空间中随时间演化最终趋近并稳定驻留的几何子集（如不动点、极限环或奇异吸引子）。',
    intuitionZh: '刻画系统的长期稳态行为，重复给药或周期生物节律常表现为相空间中的稳定极限环吸引子。',
  },
  'simplicial-complex': {
    summaryZh: '由点（0-单纯形）、边（1-单纯形）、实心三角形（2-单纯形）及高维单纯形按面相交规则粘合而成的组合拓扑结构。',
    intuitionZh: '将离散点云转化为可计算同调群的代数骨架（如 Vietoris-Rips 复形），是持续同调的计算基础。',
  },

  // ---------------- Econ / Energy (25) ----------------
  'wholesale-market': {
    summaryZh: '发电商、售电公司与大用户之间按日前或实时出清机制集中交易大宗电能与辅助服务的上游电力市场。',
    intuitionZh: '批发市场价格随供需与新能源出力剧烈波动，是形成下游零售电价与电网投资信号的源头。',
  },
  'wholesale-price': {
    summaryZh: '批发电力市场按供需边际出清形成的单位电量交易价格（常以 $/MWh 计），具有高度时变性与地域性。',
    intuitionZh: '极端天气或大型数据中心突发负荷激增时，批发价格可瞬间飙升至日常均价的数十倍。',
  },
  'grid-reinforcement': {
    summaryZh: '通过新建或升级输电线路、变电站及无功补偿设备以提升电网输送容量与可靠性的基础设施扩建工程。',
    intuitionZh: '投资周期长、资本开支大，其固定成本往往通过管制输配电价分摊至全体终端用户。',
  },
  'transmission-congestion': {
    summaryZh: '因部分输电通道达到热稳定或安全输送上限，导致廉价电源无法外送而迫使受端调用高价机组的运行阻塞状态。',
    intuitionZh: '直接拉大不同电网节点间的电价差，是节点边际电价中拥堵分量的形成根源。',
  },
  lmp: {
    summaryZh: '节点边际电价（Locational Marginal Price），表示在特定电网节点多供应 1 兆瓦时电能所需的系统最小增量成本。',
    intuitionZh: '由系统边际电能成本、输电拥堵成本与网损成本三部分构成，是精准反映时空稀缺性的价格信号。',
    formulaHint: 'LMP = Energy + Congestion + Loss',
  },
  'retail-tariff': {
    summaryZh: '售电商或公用事业公司面向终端工商业及居民用户制定的购电计费方案（如固定电价、分时电价或阶梯电价）。',
    intuitionZh: '融合了批发购电成本、过网输配费、容量摊销与风险溢价，直接决定终端账单负担。',
  },
  'residential-tariff': {
    summaryZh: '专门面向家庭居民用户的终端用电价格体系，通常受公共监管以兼顾民生可负担性与电网成本回收。',
    intuitionZh: '论文常评估数据中心等超大负荷并网是否通过推高批发电价与输配摊销间接转嫁给居民电价。',
  },
  'retail-provider': {
    summaryZh: '在竞争性电力市场中从批发市场采购电能、管理价格波动风险并向终端用户提供零售套餐的商业实体（REP）。',
    intuitionZh: '若对冲比例不足且遭遇极端批发尖峰电价，售电商可能面临严重流动性危机乃至违约破产。',
  },
  'peak-demand': {
    summaryZh: '特定统计周期（日、季或年）内电力系统所需满足的最高瞬时或小时平均用电功率负荷。',
    intuitionZh: '发电装机冗余与输电线路容量都必须按峰值负荷而非平均负荷来规划，因此峰荷主导系统容量成本。',
  },
  'monte-carlo': {
    summaryZh: '通过大量独立随机抽样重复运行系统模型，以数值近似复杂随机过程期望值、分位数与尾部风险分布的仿真方法。',
    intuitionZh: '当电价、风光出力、负荷波动与违约事件非线性耦合无法解析求解时，蒙特卡洛模拟是最可靠的风险评估工具。',
  },
  'hedge-ratio': {
    summaryZh: '售电商或能源企业通过远期合约、期货或期权锁定采购价格的电量占其预期总负荷敞口的比例。',
    intuitionZh: '提高对冲比例可压低现货尖峰电价下的违约概率，但过度对冲会在现货低价期增加套保成本。',
  },
  'data-center': {
    summaryZh: '集中部署大规模计算服务器、存储与制冷基础设施的高密度持续用电设施，尤其受 AI 算力扩张驱动快速增长。',
    intuitionZh: '具有单体功率巨大（百兆瓦至吉瓦级）、负荷率高且地理集聚的特点，正深刻重塑区域电网规划与电价均衡。',
  },
  capex: {
    summaryZh: '资本性支出（Capital Expenditure），指用于购置、建设或升级长期固定资产（如电厂、输电线路、算力集群）的一次性前期投入。',
    intuitionZh: '通常按资产使用寿命折旧摊销，与持续发生的日常运维费用（OpEx）共同构成项目全生命周期成本。',
  },
  opex: {
    summaryZh: '运营维护成本（Operating Expenditure），指设备投运后持续发生的人工、燃料、检修、保险与管理等经常性费用。',
    intuitionZh: '新能源与输电网呈现“高 CapEx、低 OpEx”特征，而燃气调峰机组则呈现相反的成本结构。',
  },
  'regulated-transmission': {
    summaryZh: '因自然垄断属性而由政府监管机构核定准许收益与过网费率、向所有市场主体无歧视开放的输电网络资产。',
    intuitionZh: '其投资回报由监管费率保障并向全网负荷分摊，因此大负荷接入引发的电网扩容存在跨用户成本外部性。',
  },
  'capacity-cost': {
    summaryZh: '为确保系统在高峰负荷与极端天气下具备足够装机充裕度而支付的固定投资与备用容量保障成本。',
    intuitionZh: '区别于随发电量变动的燃料边际成本，容量成本主要取决于机组建设投资与峰荷贡献率。',
  },
  'load-forecast': {
    summaryZh: '综合历史用电、气象、经济及新增大项目数据，对未来短期（小时/日）或中长期（年）电力需求曲线所作的定量预测。',
    intuitionZh: '是机组组合调度、市场出清与电网扩建决策的前提，预测偏差会直接转化为调度成本与可靠性风险。',
  },
  'load-profile': {
    summaryZh: '电力用户或整个电网的用电功率随时间（如一天 24 小时或全年 8760 小时）变化的典型时序形状曲线。',
    intuitionZh: '居民负荷常呈早晚双峰、商业负荷呈午间高峰，而大型数据中心接近全天候平坦高负载曲线。',
  },
  'generation-cost': {
    summaryZh: '发电厂生产单位电能所耗费的燃料、启停、碳排放及可变维护成本之和，决定机组在电力市场中的报价排序。',
    intuitionZh: '按发电边际成本由低到高排列即形成电力市场经典的“优先排序曲线”（merit order）。',
  },
  'price-cap': {
    summaryZh: '市场监管机构为防范极端稀缺或市场力滥用导致电价失控而设定的批发或零售最高允许出清价格上限。',
    intuitionZh: '例如 ERCOT 市场设定的高额稀缺电价上限既用于激励调峰投资，也决定了售电商面临的最大尾部冲击。',
  },
  'default-probability': {
    summaryZh: '市场参与者（如售电商）在特定风险情景与时间窗口内因现金流断裂而无力履约偿付的概率度量。',
    intuitionZh: '在电力市场仿真中，常随极端电价频次上升而陡增，并可通过提高对冲比例与资本缓冲加以缓释。',
  },
  'marginal-cost': {
    summaryZh: '系统多生产或供应额外一单位产品（如 1 MWh 电力）所增加的最小总成本，即总成本函数对产量的一阶导数。',
    intuitionZh: '在完全竞争电力现货市场中，最后一台中标边际机组的边际成本决定了整个市场的统一出清电价。',
    formulaHint: 'MC(q) = dC(q) / dq',
  },
  'electricity-market': {
    summaryZh: '通过竞价出清、双边合约与辅助服务机制协调发电、输电与用电实时供需平衡的制度化市场体系。',
    intuitionZh: '因电能难以低成本大规模存储且受物理潮流约束，电力市场兼具经济学竞价与工程安全约束的双重复杂性。',
  },
  'demand-response': {
    summaryZh: '终端用户响应分时电价信号或电网紧急激励，主动在高峰时段削减或转移用电负荷的柔性调节机制。',
    intuitionZh: '数据中心若能参与灵活需求响应，可显著减轻峰值扩容压力并平抑极端尖峰电价。',
  },
  'renewable-energy': {
    summaryZh: '源自风能、太阳能、水能、地热等可自然持续补充资源的清洁能源，其边际燃料成本近乎为零。',
    intuitionZh: '高比例风光并网能压低常规时段批发价格，但也因其间歇性加剧净负荷爬坡与备用容量需求。',
  },

  // ---------------- General Academic / ML / Stats (26) ----------------
  'confidence-interval': {
    summaryZh: '依据样本统计量构造的区间估计，在重复独立抽样下以给定置信水平（如 95%）覆盖未知真实总体参数。',
    intuitionZh: '区间越窄说明估计精度越高；报告点估计时附带置信区间能直观传达实验结果的不确定性范围。',
  },
  'standard-deviation': {
    summaryZh: '方差的正平方根（符号 σ 或 s），以与原始观测量相同的物理量纲衡量数据围绕均值的离散程度。',
    intuitionZh: '在论文表格中常写作“均值 ± 标准差”，用于展示多次随机种子或交叉验证下的结果波动幅度。',
    formulaHint: 'σ = √( (1/N) Σ (x_i - μ)² )',
  },
  variance: {
    summaryZh: '随机变量偏离其数学期望的平方期望值 Var(X) = E[(X - μ)²]，是刻画分布离散度与估计不稳定性的核心二阶矩。',
    intuitionZh: '在偏差-方差权衡中，高方差意味着模型对训练数据细微变化过于敏感、容易过拟合。',
    formulaHint: 'Var(X) = E[(X - E[X])²]',
  },
  regularization: {
    summaryZh: '通过在目标函数中引入复杂度惩罚项或对优化/结构施加约束，防止模型过度拟合训练噪声的一类方法。',
    intuitionZh: 'L2 权重衰减、Dropout、标签平滑与早停都属于正则化，本质是以微小训练偏差换取更低泛化方差。',
  },
  convergence: {
    summaryZh: '迭代优化算法的参数序列或目标函数值随训练步数增加逐步逼近稳定极值点或平稳分布的性质。',
    intuitionZh: '论文常同时关注收敛速度（需多少步达到目标精度）与收敛稳定性（是否对学习率与初始化敏感）。',
  },
  hyperparameter: {
    summaryZh: '在训练启动前由人工设定或外部搜索确定、不能通过常规梯度反向传播直接学得的模型与优化配置参数。',
    intuitionZh: '如学习率、批量大小、网络层数、注意力头数与正则化系数，常通过验证集调优选定。',
  },
  'computational-complexity': {
    summaryZh: '衡量算法运行时间（时间复杂度）或内存占用（空间复杂度）随输入规模增长的渐近增长阶（常用大 O 记号）。',
    intuitionZh: '例如标准自注意力相对序列长度 n 具有 O(n² d) 时间复杂度，这是长上下文加速研究的核心瓶颈。',
  },
  'loss-function': {
    summaryZh: '量化模型预测输出与真实目标标签之间偏差程度的非负标量函数，如交叉熵损失或均方误差损失。',
    intuitionZh: '充当模型训练的“打分裁判”，优化算法通过不断最小化经验损失来驱动参数学习。',
  },
  'objective-function': {
    summaryZh: '优化问题中需要最大化或最小化的总体标量函数，通常由经验损失项与正则化项（或约束惩罚项）共同组成。',
    intuitionZh: '相比单一损失函数概念更广，既涵盖最小化风险，也涵盖最大化对数似然或强化学习累计回报。',
  },
  optimization: {
    summaryZh: '在给定参数空间与约束条件下寻找使目标函数达到最优（极小或极大）参数配置的数学方法与数值算法。',
    intuitionZh: '深度学习普遍采用基于一阶随机梯度的迭代优化算法（如 SGD、Adam/AdamW）处理大规模非凸目标。',
  },
  'neural-network': {
    summaryZh: '由多层互连人工神经元通过线性权重组合与非线性激活函数级联构成、能够逼近任意复杂映射的参数化计算模型。',
    intuitionZh: '通过反向传播端到端自动从原始数据中学习分层特征，取代传统手工设计特征的范式。',
  },
  'deep-learning': {
    summaryZh: '基于具有多隐藏层深度神经网络架构，通过大数据与梯度优化自动学习层次化数据表征的机器学习分支。',
    intuitionZh: '深度结构将复杂函数分解为逐层组合的简单变换，在语言、视觉、语音与科学计算领域实现跨越式突破。',
  },
  'machine-learning': {
    summaryZh: '研究如何让计算机算法从经验数据中自动归纳统计规律、提升预测或决策性能而非依赖硬编码规则的学科。',
    intuitionZh: '按监督信号形态可分为监督学习、无监督学习、自监督学习与强化学习等主要范式。',
  },
  baseline: {
    summaryZh: '用于衡量新提出方法是否真正带来性能增益的既有标准参考模型或经典对比算法。',
    intuitionZh: '公平、强力的基线模型是评估论文实验结论可信度与方法创新幅度的参照基准。',
  },
  benchmark: {
    summaryZh: '由公开标准数据集、固定划分与统一评测指标构成的可复现测试基准，用于横向比较不同模型的能力边界。',
    intuitionZh: '如视觉领域的 ImageNet/COCO、翻译领域的 WMT 与通用语言评测集，推动整个领域客观迭代。',
  },
  'cross-validation': {
    summaryZh: '将数据集划分为 k 份互斥子集，轮流以其中一份作验证集、其余作训练集并汇总 k 次评估结果的模型评估方法。',
    intuitionZh: '在样本量有限时能更充分利用数据并降低单次随机划分带来的评估方差，常用于超参数选择。',
  },
  'learning-rate': {
    summaryZh: '梯度下降迭代中控制每次沿负梯度方向更新参数步幅大小的核心标量超参数（符号 η 或 α）。',
    intuitionZh: '过大易在最优解附近剧烈震荡甚至发散，过小则收敛极慢或停滞于不良局部极小，常配合热身与余弦退火调度。',
  },
  eigenvalue: {
    summaryZh: '线性变换（矩阵 A）作用于特定非零特征向量 v 时仅改变其伸缩倍数而不改变方向所对应的标量系数 λ。',
    intuitionZh: '主成分分析（PCA）通过协方差矩阵最大特征值定位主方差方向，也用于分析优化 Hessian 曲率与系统稳定性。',
    formulaHint: 'A v = λ v',
  },
  'probability-distribution': {
    summaryZh: '完整描述随机变量在所有可能取值（或取值区间）上发生概率规律的数学函数（概率质量函数或概率密度函数）。',
    intuitionZh: '统计建模与生成式 AI 的本质都是学习并逼近真实世界数据的潜在概率分布。',
  },
  'maximum-likelihood': {
    summaryZh: '选择使当前已观测样本出现联合概率（似然函数）达到最大的参数估计准则（MLE）。',
    intuitionZh: '最小化交叉熵等价于分类最大似然，最小化均方误差等价于高斯噪声假设下的最大似然估计。',
    formulaHint: 'θ̂_MLE = argmax_θ Σ log p(x_i | θ)',
  },
  'posterior-distribution': {
    summaryZh: '贝叶斯推断中结合先验分布与观测数据似然函数更新后得到的参数条件概率分布 p(θ | D)。',
    intuitionZh: '不仅给出参数最可能的值，还以完整分布形式定量刻画参数估计的剩余不确定性。',
    formulaHint: 'p(θ | D) ∝ p(D | θ) p(θ)',
  },
  'prior-distribution': {
    summaryZh: '贝叶斯统计中在观测到当前数据之前，基于领域知识或物理约束对未知参数分布所做的初始概率假设 p(θ)。',
    intuitionZh: '数据稀缺时先验对估计起正则化引导作用；在最大后验估计中，高斯先验等价于 L2 权重衰减。',
  },
  'dimensionality-reduction': {
    summaryZh: '将高维特征向量在尽量保留关键结构、方差或拓扑关系的前提下投影至低维子空间的变换方法（如 PCA、t-SNE、UMAP）。',
    intuitionZh: '用于缓解维度灾难、消除特征共线性、加速下游建模以及实现高维表征的二维/三维可视化。',
  },
  'time-series': {
    summaryZh: '按时间顺序依次采样记录的观测值序列，其相邻观测之间通常存在自相关、趋势、季节性或滞后动力学依赖。',
    intuitionZh: '广泛见于引力波应变、血药浓度曲线、电网负荷与金融电价等跨学科论文的核心分析对象。',
  },
  'stochastic-process': {
    summaryZh: '以时间或空间参数索引的一族随机变量集合 {X_t}，用于刻画受不确定性驱动随时间演化的动态随机系统。',
    intuitionZh: '布朗运动、泊松过程与马尔可夫链都是典型随机过程，是物理噪声、蒙特卡洛电价与扩散模型的数学基石。',
  },
  'gaussian-distribution': {
    summaryZh: '由均值 μ（中心位置）与方差 σ²（离散宽度）唯一确定的对称钟形连续概率分布，又称正态分布 N(μ, σ²)。',
    intuitionZh: '因中心极限定理成为自然界测量误差与热噪声最常见的统计模型，也是众多解析推导的默认假设。',
    formulaHint: 'f(x) = (1 / √(2πσ²)) exp( -(x - μ)² / (2σ²) )',
  },
};

const POWER_TERMS = new Set(['grid-reinforcement', 'transmission-congestion', 'peak-demand',
  'load-forecast', 'load-profile', 'demand-response', 'renewable-energy']);

/**
 * Full offline academic term definitions keyed by exact `entry.id` from `ACADEMIC_RUBY_LEXICON`.
 */
export const ACADEMIC_TERM_DEFINITIONS: Readonly<Record<string, TermDefinitionRecord>> = (() => {
  const map: Record<string, TermDefinitionRecord> = {};
  for (const entry of ACADEMIC_RUBY_LEXICON) {
    const payload = ACADEMIC_DEFINITION_PAYLOADS[entry.id];
    if (!payload) continue;
    const aliasSet = new Set<string>();
    for (const a of [...(entry.zhAliases ?? []), ...(entry.enAliases ?? []), ...(payload.aliases ?? [])]) {
      const clean = a.trim();
      if (clean && clean !== entry.zh && clean !== entry.en) {
        aliasSet.add(clean);
      }
    }
    map[entry.id] = {
      id: entry.id,
      zh: entry.zh,
      en: entry.en,
      domain: POWER_TERMS.has(entry.id) ? 'ee_power' : entry.domain ?? 'general',
      summaryZh: payload.summaryZh,
      ...(payload.summaryEn ? { summaryEn: payload.summaryEn } : {}),
      intuitionZh: payload.intuitionZh,
      ...(payload.intuitionEn ? { intuitionEn: payload.intuitionEn } : {}),
      ...(payload.formulaHint ? { formulaHint: payload.formulaHint } : {}),
      ...(aliasSet.size > 0 ? { aliases: Array.from(aliasSet) } : {}),
      isSymbol: false,
    };
  }
  return map;
})();

/**
 * Curated offline definitions for ~50 high-frequency academic math symbols and acronyms
 * across Transformer/NLP, CV/ResNet, Physics/LIGO, Pharma/TDA, Energy/Econ, and Math.
 */
export const MATH_SYMBOL_DEFINITIONS: readonly TermDefinitionRecord[] = [
  // ---------------- Transformer / NLP Symbols ----------------
  {
    id: 'sym:d_k',
    zh: '键/查询维度',
    en: 'd_k',
    domain: 'nlp',
    summaryZh: '注意力机制中单个头（head）内查询向量 Q 与键向量 K 的特征维度，也是缩放点积注意力缩放因子 1/√d_k 中的分母参数。',
    intuitionZh: '在标准多头注意力中常取 d_k = d_model / h（如 512 / 8 = 64），确保多头并行总计算量与单头全维相当。',
    formulaHint: 'd_k = d_model / h',
    aliases: ['d_{k}', 'dₖ', 'dk'],
    isSymbol: true,
  },
  {
    id: 'sym:d_v',
    zh: '值向量维度',
    en: 'd_v',
    domain: 'nlp',
    summaryZh: '注意力机制中单个头内值向量 V 的特征维度，决定每个注意力头输出向量的长度。',
    intuitionZh: '理论上可与 d_k 不同，实际 Transformer 实现通常设 d_v = d_k = d_model / h 以便统一投影矩阵尺寸。',
    formulaHint: 'd_v = d_model / h',
    aliases: ['d_{v}', 'dᵥ', 'dv'],
    isSymbol: true,
  },
  {
    id: 'sym:d_model',
    zh: '模型隐藏维度',
    en: 'd_model',
    domain: 'nlp',
    summaryZh: 'Transformer 全网络（词嵌入、残差流、注意力输出与层归一化）统一采用的隐藏表征向量宽度。',
    intuitionZh: '原始 Transformer Base 取 d_model = 512、Big 取 1024，直接决定单层表征容量与参数规模。',
    formulaHint: 'x_i ∈ ℝ^(d_model)',
    aliases: ['d_{model}', 'd_{\\text{model}}', 'd_{\\mathrm{model}}', 'dmodel'],
    isSymbol: true,
  },
  {
    id: 'sym:d_ff',
    zh: '前馈网络中间维度',
    en: 'd_ff',
    domain: 'nlp',
    summaryZh: 'Transformer 逐位置前馈网络（FFN）内部升维隐藏层的宽度，通常设为 d_model 的 4 倍。',
    intuitionZh: '原论文中 d_model = 512 时取 d_ff = 2048，先升维提供非线性变换空间再投影回 d_model。',
    formulaHint: 'd_ff ≈ 4 × d_model',
    aliases: ['d_{ff}', 'dff'],
    isSymbol: true,
  },
  {
    id: 'sym:Q',
    zh: '查询矩阵',
    en: 'Q',
    domain: 'nlp',
    summaryZh: '将序列中所有位置的查询向量按行堆叠构成的矩阵，与键矩阵转置相乘以计算全局注意力相关性打分。',
    intuitionZh: '形状为 (seq_len, d_k)，代表“当前各位置正在寻找什么上下文信息”。',
    formulaHint: 'Q = X W^Q ∈ ℝ^(n × d_k)',
    aliases: ['Query'],
    isSymbol: true,
  },
  {
    id: 'sym:K',
    zh: '键矩阵',
    en: 'K',
    domain: 'nlp',
    summaryZh: '将上下文序列中各候选位置的键向量按行堆叠构成的矩阵，用于响应查询矩阵 Q 的点积检索。',
    intuitionZh: '形状为 (src_len, d_k)，与 Q 的乘积 QKᵀ 给出任意两位置间的原始相关性矩阵。',
    formulaHint: 'K = X W^K ∈ ℝ^(m × d_k)',
    aliases: ['Key'],
    isSymbol: true,
  },
  {
    id: 'sym:V',
    zh: '值矩阵',
    en: 'V',
    domain: 'nlp',
    summaryZh: '将上下文序列中各位置的内容值向量按行堆叠构成的矩阵，经注意力权重矩阵左乘后生成加权汇聚输出。',
    intuitionZh: '形状为 (src_len, d_v)，承载最终要传递给目标位置的实际语义特征。',
    formulaHint: 'V = X W^V ∈ ℝ^(m × d_v)',
    aliases: ['Value'],
    isSymbol: true,
  },
  {
    id: 'sym:W_i^Q',
    zh: '第 i 头查询投影矩阵',
    en: 'W_i^Q',
    domain: 'nlp',
    summaryZh: '多头注意力中将输入表征从 d_model 维线性映射到第 i 个头专属查询子空间（d_k 维）的可学习权重矩阵。',
    intuitionZh: '每个头拥有独立的 W_i^Q，从而学习从不同语义视角提出检索问题。',
    formulaHint: 'W_i^Q ∈ ℝ^(d_model × d_k)',
    aliases: ['W_{i}^{Q}', 'W^Q_i', 'W^{Q}_{i}', 'W_i^{Q}', 'W^Q', 'W^{Q}'],
    isSymbol: true,
  },
  {
    id: 'sym:W_i^K',
    zh: '第 i 头键投影矩阵',
    en: 'W_i^K',
    domain: 'nlp',
    summaryZh: '多头注意力中将输入表征线性映射到第 i 个头键子空间（d_k 维）的可学习参数矩阵。',
    intuitionZh: '与 W_i^Q 配对决定第 i 个注意力头专门识别哪一类上下文匹配模式。',
    formulaHint: 'W_i^K ∈ ℝ^(d_model × d_k)',
    aliases: ['W_{i}^{K}', 'W^K_i', 'W^{K}_{i}', 'W_i^{K}', 'W^K', 'W^{K}'],
    isSymbol: true,
  },
  {
    id: 'sym:W_i^V',
    zh: '第 i 头值投影矩阵',
    en: 'W_i^V',
    domain: 'nlp',
    summaryZh: '多头注意力中将输入表征线性映射到第 i 个头值子空间（d_v 维）的可学习参数矩阵。',
    intuitionZh: '筛选并压缩当前注意力头真正需要向下游传递的那部分内容特征。',
    formulaHint: 'W_i^V ∈ ℝ^(d_model × d_v)',
    aliases: ['W_{i}^{V}', 'W^V_i', 'W^{V}_{i}', 'W_i^{V}', 'W^V', 'W^{V}'],
    isSymbol: true,
  },
  {
    id: 'sym:W^O',
    zh: '多头输出投影矩阵',
    en: 'W^O',
    domain: 'nlp',
    summaryZh: '将 h 个注意力头拼接后的向量（h·d_v 维）重新融合并线性投影回模型主维 d_model 的可学习矩阵。',
    intuitionZh: '负责把各个独立头捕获的互补信息跨子空间混合，输出给残差连接与下一子层。',
    formulaHint: 'W^O ∈ ℝ^(h d_v × d_model)',
    aliases: ['W^{O}', 'W_O', 'W_{O}'],
    isSymbol: true,
  },
  {
    id: 'sym:PE',
    zh: '位置编码',
    en: 'PE',
    domain: 'nlp',
    summaryZh: 'Positional Encoding 的标准记号，表示在位置 pos 与维度索引 i 处叠加到词嵌入上的位置向量函数。',
    intuitionZh: '正弦余弦 PE 利用三角恒等式使相对位移可表示为线性变换，支持外推至更长序列。',
    formulaHint: 'PE_(pos,2i) = sin(pos / 10000^(2i/d_model))',
    aliases: ['PE(pos)', 'PE_{pos}'],
    isSymbol: true,
  },
  {
    id: 'sym:h',
    zh: '注意力头数',
    en: 'h',
    domain: 'nlp',
    summaryZh: '多头注意力机制中并行划分的注意力子空间数量（如原论文默认 h = 8）；在物理语境中也常表示引力波应变幅值。',
    intuitionZh: '在总维度 d_model 固定时，增大 h 会让单头维度 d_k = d_model / h 变小，需在多样性与单头表达力间平衡。',
    formulaHint: 'h = d_model / d_k',
    isSymbol: true,
  },
  {
    id: 'sym:N',
    zh: '堆叠层数 / 样本总量',
    en: 'N',
    domain: 'math',
    summaryZh: '在 Transformer 架构中表示编码器或解码器相同模块的堆叠层数（如 N = 6），在统计与 ML 论文中常表示样本总数。',
    intuitionZh: '阅读公式时结合上下文区分：结构图中的 “N×” 指层数深度，求和号 Σ_{i=1}^N 指样本量。',
    isSymbol: true,
  },
  {
    id: 'sym:L',
    zh: '损失函数 / 序列长度 / 臂长',
    en: 'L',
    domain: 'math',
    summaryZh: '论文高频记号：机器学习中常指目标损失函数 L(θ) 或网络层数/序列长度，LIGO 物理论文中指干涉仪真空臂长（4 km）。',
    intuitionZh: '具体含义高度依赖上下文，常见搭配如 ∇L（损失梯度）、ΔL/L（应变定义）。',
    aliases: ['\\mathcal{L}'],
    isSymbol: true,
  },
  {
    id: 'sym:softmax',
    zh: '归一化指数函数',
    en: 'softmax',
    domain: 'nlp',
    summaryZh: '将任意实值打分向量映射为正值且和为 1 的概率分布算子，广泛用于注意力归一化与多分类输出层。',
    intuitionZh: '对最大值具有放大聚焦效应，可看作不可微 argmax 操作的光滑可微近似。',
    formulaHint: 'softmax(z)_i = exp(z_i) / Σ_j exp(z_j)',
    aliases: ['Softmax'],
    isSymbol: true,
  },
  {
    id: 'sym:ReLU',
    zh: '线性整流激活函数',
    en: 'ReLU',
    domain: 'cv',
    summaryZh: 'Rectified Linear Unit，将负输入截断为 0、正输入保持恒等的逐元素分段线性激活函数。',
    intuitionZh: '计算极其高效且正半轴导数恒为 1，大幅缓解深层网络梯度消失问题，是 ResNet 与早期 Transformer 的默认激活。',
    formulaHint: 'ReLU(x) = max(0, x)',
    aliases: ['relu'],
    isSymbol: true,
  },
  {
    id: 'sym:LayerNorm',
    zh: '层归一化算子',
    en: 'LayerNorm',
    domain: 'nlp',
    summaryZh: '对单个词元或样本的所有隐藏特征维度独立做零均值单位方差标准化并施加仿射变换的归一化算子。',
    intuitionZh: '常见 Post-LN（先残差后归一化）与 Pre-LN（先归一化再进子层）两种排布，现代大模型普遍偏好更稳的 Pre-LN。',
    formulaHint: 'LayerNorm(x) = γ ⊙ (x - μ) / √(σ² + ε) + β',
    aliases: ['LN', 'layernorm'],
    isSymbol: true,
  },
  {
    id: 'sym:BLEU',
    zh: '双语评估替补指标',
    en: 'BLEU',
    domain: 'nlp',
    summaryZh: 'Bilingual Evaluation Understudy，基于候选译文与参考译文间多阶 n-gram 精确率几何平均与过短惩罚的自动翻译评测分。',
    intuitionZh: '取值通常以 0–100 表示，分数越高代表与人工参考译文词汇短语重合度越高，是机器翻译论文的经典主指标。',
    formulaHint: 'BLEU = BP · exp( Σ w_n log p_n )',
    aliases: ['BLEU-4'],
    isSymbol: true,
  },
  {
    id: 'sym:FFN',
    zh: '逐位置前馈网络',
    en: 'FFN',
    domain: 'nlp',
    summaryZh: 'Feed-Forward Network 的缩写，指 Transformer 每层注意力模块之后对各词元独立施加的两层全连接非线性网络。',
    intuitionZh: '占据标准 Transformer 约三分之二的参数量，研究表明其承担了大量事实知识的键值记忆功能。',
    formulaHint: 'FFN(x) = W₂ · σ(W₁ x + b₁) + b₂',
    isSymbol: true,
  },
  {
    id: 'sym:MHA',
    zh: '多头注意力缩写',
    en: 'MHA',
    domain: 'nlp',
    summaryZh: 'Multi-Head Attention 的常见论文缩写，通过多组并行投影子空间联合捕获序列的多维度依赖关系。',
    intuitionZh: '在现代大模型变体中常与 MQA（多查询注意力）和 GQA（分组查询注意力）对比讨论显存带宽权衡。',
    isSymbol: true,
  },

  // ---------------- CV / ResNet / Deep Learning Symbols ----------------
  {
    id: 'sym:F(x)',
    zh: '残差映射函数',
    en: 'F(x)',
    domain: 'cv',
    summaryZh: 'ResNet 残差块主干非线性卷积层所要拟合的残差函数 F(x) = H(x) - x，通常写作 F(x, {W_i})。',
    intuitionZh: '让网络专注学习输入相对期望输出的“增量修正”，而非从零重建完整特征表示。',
    formulaHint: 'F(x) = H(x) - x',
    aliases: ['\\mathcal{F}(x)', 'F(x,{W_i})'],
    isSymbol: true,
  },
  {
    id: 'sym:H(x)',
    zh: '底层目标映射',
    en: 'H(x)',
    domain: 'cv',
    summaryZh: 'ResNet 论文中记号化的数层堆叠网络期望逼近的潜在理想映射，分解为残差项与恒等项之和 H(x) = F(x) + x。',
    intuitionZh: '当某几层不需要改变特征时，网络只需令 F(x) → 0 即可轻松实现 H(x) = x。',
    formulaHint: 'H(x) = F(x) + x',
    aliases: ['\\mathcal{H}(x)'],
    isSymbol: true,
  },
  {
    id: 'sym:BN',
    zh: '批归一化缩写',
    en: 'BN',
    domain: 'cv',
    summaryZh: 'Batch Normalization 的通用缩写，在训练小批量内按通道做均值方差归一化以加速卷积网络收敛。',
    intuitionZh: '推理阶段改用训练期累积的滑动均值与方差，并可数学融合进前一层卷积权重中实现零额外延迟。',
    aliases: ['BatchNorm'],
    isSymbol: true,
  },
  {
    id: 'sym:CNN',
    zh: '卷积神经网络',
    en: 'CNN',
    domain: 'cv',
    summaryZh: 'Convolutional Neural Network，以局部感受野、权值共享卷积层与空间下采样为核心的深度学习架构家族。',
    intuitionZh: '自带二维平移归纳偏置，在图像分类、目标检测与医学影像分析中极具数据与参数效率。',
    aliases: ['ConvNet'],
    isSymbol: true,
  },
  {
    id: 'sym:RNN',
    zh: '循环神经网络',
    en: 'RNN',
    domain: 'nlp',
    summaryZh: 'Recurrent Neural Network，通过在时间步间传递隐藏状态处理变长序列数据的经典神经网络家族。',
    intuitionZh: '因需严格按时间步串行更新且长序列易发梯度消失，在长文本任务上已被 Transformer 广泛替代。',
    formulaHint: 'h_t = f(W_h h_{t-1} + W_x x_t + b)',
    isSymbol: true,
  },
  {
    id: 'sym:LSTM',
    zh: '长短期记忆网络',
    en: 'LSTM',
    domain: 'nlp',
    summaryZh: 'Long Short-Term Memory，引入遗忘门、输入门、输出门与细胞状态路径以缓解普通 RNN 梯度消失的门控循环架构。',
    intuitionZh: '细胞状态的加性更新机制使重要历史信息可跨越较长步数保留，曾长期统治翻译与语音识别领域。',
    isSymbol: true,
  },
  {
    id: 'sym:Adam',
    zh: '自适应矩估计优化器',
    en: 'Adam',
    domain: 'general',
    summaryZh: 'Adaptive Moment Estimation，结合梯度一阶矩（动量）与二阶矩（自适应学习率缩放）的主流随机优化算法。',
    intuitionZh: '对初始学习率与特征尺度差异更宽容，与解耦权重衰减结合的 AdamW 是现代 Transformer 训练的标准配置。',
    aliases: ['AdamW'],
    isSymbol: true,
  },

  // ---------------- Physics / LIGO Symbols ----------------
  {
    id: 'sym:SNR',
    zh: '信噪比缩写',
    en: 'SNR',
    domain: 'physics',
    summaryZh: 'Signal-to-Noise Ratio，量化有用信号幅值或功率与背景噪声标准差或功率之比的核心探测指标（常记作 ρ）。',
    summaryEn:
      'Signal-to-Noise Ratio: core detection metric quantifying signal amplitude or power relative to background noise (often denoted ρ).',
    intuitionZh: 'GW150914 的双台联合匹配滤波信噪比高达 24，对应超过 5.1σ 的极高发现显著性。',
    intuitionEn:
      'GW150914 achieved a combined two-detector matched-filter SNR of 24, corresponding to a discovery significance above 5.1σ.',
    formulaHint: 'ρ² = 4 Re ∫ [s̃(f) h̃*(f) / S_n(f)] df',
    aliases: ['signal-to-noise ratio'],
    isSymbol: true,
  },
  {
    id: 'sym:h(t)',
    zh: '时域引力波应变',
    en: 'h(t)',
    domain: 'physics',
    summaryZh: '引力波经过干涉仪时随时间 t 变化的无量纲相对臂长形变信号，叠加了“+”与“×”两种偏振的探测器响应。',
    intuitionZh: 'LIGO 论文经典图 1 纵轴即绘制经带通滤波后的 h(t) 波形（量级 10⁻²¹），与数值相对论预测高度重合。',
    formulaHint: 'h(t) = F_+ h_+(t) + F_× h_×(t)',
    aliases: ['h_+(t)', 'h_×(t)'],
    isSymbol: true,
  },
  {
    id: 'sym:M_sun',
    zh: '太阳质量符号',
    en: 'M_⊙',
    domain: 'physics',
    summaryZh: '天体物理学标准质量单位符号，代表一个太阳的质量（约 1.9885 × 10³⁰ kg）。',
    intuitionZh: '引力波论文中黑洞质量如 “36 M_⊙” 即表示该黑洞质量约为太阳的 36 倍。',
    formulaHint: 'M_⊙ ≈ 1.9885 × 10³⁰ kg',
    aliases: ['M_{⊙}', 'M_\\odot', 'M_{\\odot}', 'M⊙', 'M_sun', 'M_{sun}'],
    isSymbol: true,
  },
  {
    id: 'sym:M_c',
    zh: '啁啾质量符号',
    en: 'M_c',
    domain: 'physics',
    summaryZh: '双致密星引力波旋进相位演化的主导等效质量参数记号（亦常写作花体 𝓜）。',
    intuitionZh: '频率爬升速率 df/dt 直接由 M_c 控制，因此可从旋进信号中以远高于单星质量的精度测出。',
    formulaHint: 'M_c = (m₁ m₂)^(3/5) / (m₁ + m₂)^(1/5)',
    aliases: ['M_{c}', '\\mathcal{M}', '𝓜'],
    isSymbol: true,
  },
  {
    id: 'sym:GW',
    zh: '引力波缩写',
    en: 'GW',
    domain: 'physics',
    summaryZh: 'Gravitational Wave 的标准缩写，同时也用作引力波探测事件编号前缀（如 GW150914 表示 2015 年 9 月 14 日事件）。',
    intuitionZh: '看到 GW 加六位数字即代表按年月日命名的已确认引力波天文观测事件。',
    isSymbol: true,
  },
  {
    id: 'sym:LIGO',
    zh: '激光干涉引力波天文台',
    en: 'LIGO',
    domain: 'physics',
    summaryZh: 'Laser Interferometer Gravitational-Wave Observatory，位于美国华盛顿州与路易斯安那州的双站 4 公里激光干涉仪设施。',
    intuitionZh: '2015 年首次直接探测到双黑洞并合引力波 GW150914，其核心奠基者获 2017 年诺贝尔物理学奖。',
    aliases: ['aLIGO'],
    isSymbol: true,
  },
  {
    id: 'sym:GR',
    zh: '广义相对论缩写',
    en: 'GR',
    domain: 'physics',
    summaryZh: 'General Relativity 的标准简称，爱因斯坦建立的将引力解释为四维时空曲率的现代引力理论。',
    intuitionZh: '引力波观测数据常用于强场极端条件下的“检验 GR”（tests of GR），验证是否存在偏离爱因斯坦理论的新物理。',
    isSymbol: true,
  },
  {
    id: 'sym:NR',
    zh: '数值相对论缩写',
    en: 'NR',
    domain: 'physics',
    summaryZh: 'Numerical Relativity 的标准简称，指用大规模数值模拟直接求解爱因斯坦场方程以计算强场双黑洞并合波形的方法。',
    intuitionZh: '论文波形对比图中的 “NR waveform” 即代表由数值相对论精确算出的理论基准曲线。',
    isSymbol: true,
  },

  // ---------------- Pharma / TDA Symbols ----------------
  {
    id: 'sym:TDA',
    zh: '拓扑数据分析缩写',
    en: 'TDA',
    domain: 'pharma',
    summaryZh: 'Topological Data Analysis 的简称，利用持续同调等代数拓扑工具从高维含噪数据中提取稳健几何形状特征。',
    intuitionZh: '在药代动力学中可通过延迟嵌入把血药浓度振荡转化为可量化的拓扑环洞信号。',
    isSymbol: true,
  },
  {
    id: 'sym:PK',
    zh: '药代动力学缩写',
    en: 'PK',
    domain: 'pharma',
    summaryZh: 'Pharmacokinetics 的标准简称，定量研究药物在体内吸收、分布、代谢与排泄随时间演变的浓度规律。',
    intuitionZh: '常见核心指标包括 C_max（峰浓度）、T_max（达峰时间）、AUC（暴露量）、CL（清除率）与 t₁/₂（半衰期）。',
    isSymbol: true,
  },
  {
    id: 'sym:PD',
    zh: '药效动力学缩写',
    en: 'PD',
    domain: 'pharma',
    summaryZh: 'Pharmacodynamics 的标准简称，定量描述药物体内浓度与其产生的药理效应、疗效及毒性反应之间的量效关系。',
    intuitionZh: '与 PK 联用构成 PK/PD 建模，连接“给药方案 → 体内浓度 → 临床疗效”完整因果链条。',
    isSymbol: true,
  },
  {
    id: 'sym:AUC',
    zh: '曲线下面积',
    en: 'AUC',
    domain: 'pharma',
    summaryZh: 'Area Under the Curve：在药代动力学中指血药浓度-时间曲线下面积（衡量总药物暴露量）；在机器学习中指 ROC 曲线下面积。',
    intuitionZh: 'PK 论文里 AUC 越大代表体内总暴露量越高；分类论文里 AUC 越接近 1 代表模型排序区分能力越强。',
    formulaHint: 'AUC = ∫₀^∞ C(t) dt',
    aliases: ['AUROC'],
    isSymbol: true,
  },

  // ---------------- Energy / Econ Symbols ----------------
  {
    id: 'sym:ERCOT',
    zh: '得克萨斯电力可靠性委员会',
    en: 'ERCOT',
    domain: 'ee_power',
    summaryZh: 'Electric Reliability Council of Texas，运营美国得州覆盖约 90% 负荷的独立孤网电力系统与纯能量竞争性批发市场。',
    summaryEn:
      'Electric Reliability Council of Texas: independent grid operator managing roughly 90% of Texas electricity load in a competitive energy-only wholesale market.',
    intuitionZh: '因高比例新能源、低互联度、高稀缺电价上限及巨量 AI 数据中心聚集，成为能源经济论文最受关注的真实样本市场。',
    intuitionEn:
      'High renewable penetration, limited external interconnections, high scarcity price caps, and rapid data-center load growth make ERCOT a key benchmark in energy economics.',
    aliases: ['Electric Reliability Council of Texas'],
    isSymbol: true,
  },
  {
    id: 'sym:LMP',
    zh: '节点边际电价缩写',
    en: 'LMP',
    domain: 'econ',
    summaryZh: 'Locational Marginal Price 的标准简称，度量电网某一特定节点新增 1 MWh 供电需求引起的系统边际增量成本。',
    summaryEn:
      'Locational Marginal Price: incremental system cost of supplying an additional 1 MWh of electricity at a specific grid node.',
    intuitionZh: '直接把输电拥堵的空间成本货币化，引导新电源与数据中心选址避开严重阻塞节点。',
    intuitionEn:
      'Prices spatial transmission congestion directly, signaling new generation and data-center siting away from congested nodes.',
    formulaHint: 'LMP = Marginal Energy + Congestion + Loss',
    isSymbol: true,
  },
  {
    id: 'sym:MW',
    zh: '兆瓦（功率单位）',
    en: 'MW',
    domain: 'ee_power',
    summaryZh: 'Megawatt，等于 10⁶ 瓦特（1000 千瓦）的电功率单位；与时间乘积 MWh（兆瓦时）用于计量电能产量或消费量。',
    summaryEn:
      'Megawatt: unit of electrical power equal to 10⁶ watts (1,000 kW); multiplied by time, MWh measures electrical energy generated or consumed.',
    intuitionZh: '1 MW 持续供电大约可满足数百户美国家庭常态用电，而一座超大规模 AI 数据中心负荷可达 100–1000 MW。',
    intuitionEn:
      '1 MW continuously powers several hundred average US homes, whereas hyperscale AI data centers can draw 100–1,000 MW.',
    formulaHint: '1 MW = 10⁶ W;  1 GW = 1000 MW',
    aliases: ['MWh', 'GW_power'],
    isSymbol: true,
  },

  // ---------------- Core Math Operators & Greek Symbols ----------------
  {
    id: 'sym:nabla',
    zh: '梯度 / 哈密顿算子',
    en: '∇',
    domain: 'math',
    summaryZh: '向量微分算子（Nabla），作用于标量函数给出由各偏导数组成的梯度向量 ∇f，作用于向量场可构成散度与旋度。',
    intuitionZh: '在优化公式 θ ← θ - η∇L(θ) 中代表损失函数对参数的梯度，指引参数向下降最陡方向更新。',
    formulaHint: '∇f = (∂f/∂x₁, …, ∂f/∂x_n)',
    aliases: ['\\nabla', 'nabla'],
    isSymbol: true,
  },
  {
    id: 'sym:lambda',
    zh: '正则化系数 / 特征值 / 波长',
    en: 'λ',
    domain: 'math',
    summaryZh: '高频希腊字母符号：优化中常表正则化惩罚权重或拉格朗日乘子，线性代数中表特征值，物理中表波长或消除速率常数。',
    intuitionZh: '在损失函数 L + λ‖θ‖² 中，λ 越大代表对模型复杂度的约束惩罚越强。',
    aliases: ['\\lambda', 'lambda'],
    isSymbol: true,
  },
  {
    id: 'sym:sigma',
    zh: '标准差 / 激活函数',
    en: 'σ',
    domain: 'math',
    summaryZh: '小写西格玛：统计学中表总体标准差（σ² 为方差），神经网络公式中常表 Sigmoid 或通用非线性激活函数 σ(·)。',
    intuitionZh: '在实验显著性语境中（如 5σ 发现标准），σ 衡量观测偏离零假设背景噪声的标准差倍数。',
    formulaHint: 'σ(x) = 1 / (1 + e⁻ˣ)',
    aliases: ['\\sigma', 'sigma'],
    isSymbol: true,
  },
  {
    id: 'sym:theta',
    zh: '模型参数向量 / 角度',
    en: 'θ',
    domain: 'math',
    summaryZh: '机器学习与统计推断中最常用的待估参数集合总记号（包括全部神经网络权重与偏置），在几何与物理中也表示角度。',
    intuitionZh: '看到 f_θ(x) 或 p_θ(y|x) 即表示由可训练参数 θ 决定的参数化模型或概率分布。',
    aliases: ['\\theta', 'theta'],
    isSymbol: true,
  },
  {
    id: 'sym:Sigma',
    zh: '求和符号 / 协方差矩阵',
    en: 'Σ',
    domain: 'math',
    summaryZh: '大写西格玛：作为算子表示离散序列累加求和，作为粗体矩阵符号常表示多维高斯分布的协方差矩阵。',
    intuitionZh: '结合上下标判断：带上下限 Σ_{i=1}^n 为连加求和；出现在 N(μ, Σ) 中则代表协方差矩阵。',
    aliases: ['\\Sigma', '\\sum', 'Sigma'],
    isSymbol: true,
  },
  {
    id: 'sym:R',
    zh: '实数集 / 欧氏空间',
    en: 'ℝ',
    domain: 'math',
    summaryZh: '全体实数构成的集合（黑板粗体 R）；ℝⁿ 表示 n 维实向量空间，ℝ^(m×n) 表示 m 行 n 列的实数矩阵空间。',
    intuitionZh: '论文中写作 x ∈ ℝ^(d_model) 用于简洁声明张量或向量的精确维度与实数取值域。',
    formulaHint: 'W ∈ ℝ^(d_in × d_out)',
    aliases: ['\\mathbb{R}', '\\R', 'ℝ^n', 'ℝ^d'],
    isSymbol: true,
  },
  {
    id: 'sym:epsilon',
    zh: '极小常数 / 平滑与误差项',
    en: 'ε',
    domain: 'math',
    summaryZh: '表示极小正数（如归一化分母防除零项 10⁻⁶）、标签平滑比例、随机噪声项或差分隐私预算参数的常用希腊字母。',
    intuitionZh: '在 LayerNorm / Adam 分母中出现 √(v + ε) 主要是为了保证数值稳定性，避免除以零。',
    aliases: ['\\epsilon', '\\varepsilon', 'epsilon'],
    isSymbol: true,
  },
  {
    id: 'sym:alpha',
    zh: '学习率 / 显著性水平 / 注意力权重',
    en: 'α',
    domain: 'math',
    summaryZh: '常见超参数与系数记号：优化中常表学习率或插值权重，统计检验中表显著性水平（如 α = 0.05），注意力中表归一化权重 α_ij。',
    intuitionZh: '在凸组合 αx + (1-α)y 中常限定 α ∈ [0, 1]，用于平滑混合两个项的贡献。',
    aliases: ['\\alpha', 'alpha'],
    isSymbol: true,
  },
  {
    id: 'sym:beta',
    zh: '动量衰减系数 / 回归系数 / 贝蒂数',
    en: 'β',
    domain: 'math',
    summaryZh: '常用于 Adam 一阶/二阶矩衰减系数（β₁, β₂）、线性回归斜率参数、VAE 散度权重或代数拓扑中的第 k 贝蒂数 β_k。',
    intuitionZh: '在 Transformer 原论文中 Adam 采用 β₁ = 0.9, β₂ = 0.98 控制梯度动量与二阶矩记忆窗口。',
    aliases: ['\\beta', 'beta'],
    isSymbol: true,
  },
];

// ---------------- Lookup Indexes & Normalization ----------------

const HAN_RE = /\p{Script=Han}/u;
const LATIN_RE = /[A-Za-z]/;

const UNICODE_SUBSCRIPT_MAP: Record<string, string> = {
  '₀': '_0',
  '₁': '_1',
  '₂': '_2',
  '₃': '_3',
  '₄': '_4',
  '₅': '_5',
  '₆': '_6',
  '₇': '_7',
  '₈': '_8',
  '₉': '_9',
  'ᵢ': '_i',
  'ⱼ': '_j',
  'ₖ': '_k',
  'ᵥ': '_v',
  'ₙ': '_n',
  'ₘ': '_m',
};

const LATEX_COMMAND_MAP: ReadonlyArray<readonly [RegExp, string]> = [
  [/\\mathbb\{R\}/g, 'ℝ'],
  [/\\R(?![A-Za-z])/g, 'ℝ'],
  [/\\odot(?![A-Za-z])/g, '⊙'],
  [/\\nabla(?![A-Za-z])/g, '∇'],
  [/\\lambda(?![A-Za-z])/g, 'λ'],
  [/\\sigma(?![A-Za-z])/g, 'σ'],
  [/\\theta(?![A-Za-z])/g, 'θ'],
  [/\\Sigma(?![A-Za-z])/g, 'Σ'],
  [/\\sum(?![A-Za-z])/g, 'Σ'],
  [/\\varepsilon(?![A-Za-z])/g, 'ε'],
  [/\\epsilon(?![A-Za-z])/g, 'ε'],
  [/\\alpha(?![A-Za-z])/g, 'α'],
  [/\\beta(?![A-Za-z])/g, 'β'],
];

function normalizeTextKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ');
}

function normalizeSymbolKey(raw: string): string {
  let s = raw.trim();
  if (!s) return '';

  // Strip surrounding math delimiters ($...$, \(...\), \[...\])
  s = s
    .replace(/^\$\$?([\s\S]*?)\$\$?$/, '$1')
    .replace(/^\\\(([\s\S]*?)\\\)$/, '$1')
    .replace(/^\\\[([\s\S]*?)\\\]$/, '$1')
    .trim();

  // Unwrap styling macros such as \text{model}, \mathrm{model}, \mathcal{F}
  let prev = '';
  while (prev !== s) {
    prev = s;
    s = s.replace(/\\(?:text|mathrm|mathbf|mathit|mathcal|mathsf|operatorname)\{([^{}]*)\}/g, '$1');
  }

  for (const [pattern, replacement] of LATEX_COMMAND_MAP) {
    s = s.replace(pattern, replacement);
  }

  // Convert Unicode subscript chars to ASCII `_x`
  s = s.replace(/[₀₁₂₃₄₅₆₇₈₉ᵢⱼₖᵥₙₘ]/g, (ch) => UNICODE_SUBSCRIPT_MAP[ch] ?? ch);

  // Strip braces & whitespace so `d_{k}` -> `d_k`, `W_{i}^{Q}` -> `W_i^Q`, `F ( x )` -> `F(x)`
  s = s.replace(/[{}]/g, '').replace(/\s+/g, '');

  // Canonicalize superscript-before-subscript order: `W^Q_i` -> `W_i^Q`
  s = s.replace(/^([A-Za-z]+)\^([A-Za-z0-9]+)_([A-Za-z0-9]+)$/, '$1_$3^$2');

  return s;
}

function isValidRubyPair(zh: string, en: string): boolean {
  if (!zh || !en) return false;
  if (!HAN_RE.test(zh) || !LATIN_RE.test(en)) return false;
  return zh.trim().toLowerCase() !== en.trim().toLowerCase();
}

const BY_ID = new Map<string, TermDefinitionRecord>();
const ZH_MAP = new Map<string, TermDefinitionRecord>();
const EN_PRIMARY_MAP = new Map<string, TermDefinitionRecord>();
const EN_ALIAS_MAP = new Map<string, TermDefinitionRecord>();
const SYMBOL_EXACT_MAP = new Map<string, TermDefinitionRecord>();
const SYMBOL_FOLDED_MAP = new Map<string, TermDefinitionRecord>();

function toSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Build indexes once at module load for O(1) instant hover/click lookups
for (const record of Object.values(ACADEMIC_TERM_DEFINITIONS)) {
  BY_ID.set(record.id, record);
  ZH_MAP.set(record.zh.trim(), record);

  const enNorm = normalizeTextKey(record.en);
  const existingPrimary = EN_PRIMARY_MAP.get(enNorm);
  // Prefer exact canonical id match on shared EN strings (e.g. `query` over `query-vector`)
  if (!existingPrimary || record.id === toSlug(record.en)) {
    EN_PRIMARY_MAP.set(enNorm, record);
  }

  if (record.aliases) {
    for (const alias of record.aliases) {
      const trimmed = alias.trim();
      if (!trimmed) continue;
      if (HAN_RE.test(trimmed)) {
        if (!ZH_MAP.has(trimmed)) ZH_MAP.set(trimmed, record);
      } else {
        const aliasNorm = normalizeTextKey(trimmed);
        if (!EN_ALIAS_MAP.has(aliasNorm)) EN_ALIAS_MAP.set(aliasNorm, record);
      }
    }
  }
}

for (const sym of MATH_SYMBOL_DEFINITIONS) {
  BY_ID.set(sym.id, sym);
  if (!ZH_MAP.has(sym.zh.trim())) {
    ZH_MAP.set(sym.zh.trim(), sym);
  }

  const keys = [sym.en, ...(sym.aliases ?? [])];
  for (const rawKey of keys) {
    const norm = normalizeSymbolKey(rawKey);
    if (!norm) continue;
    if (!SYMBOL_EXACT_MAP.has(norm)) {
      SYMBOL_EXACT_MAP.set(norm, sym);
    }
    const folded = norm.toLowerCase();
    if (!SYMBOL_FOLDED_MAP.has(folded)) {
      SYMBOL_FOLDED_MAP.set(folded, sym);
    }
  }
}

function lookupSymbol(raw: string): TermDefinitionRecord | null {
  const norm = normalizeSymbolKey(raw);
  if (!norm) return null;
  const exact = SYMBOL_EXACT_MAP.get(norm);
  if (exact) return exact;

  // Avoid case-folding single Greek characters where case carries distinct meanings (Σ vs σ)
  if (norm.length > 1 || /^[A-Za-z]$/.test(norm)) {
    const folded = SYMBOL_FOLDED_MAP.get(norm.toLowerCase());
    if (folded) return folded;
  }
  return null;
}

function lookupByEn(raw: string): TermDefinitionRecord | null {
  const norm = normalizeTextKey(raw);
  if (!norm) return null;
  const primary = EN_PRIMARY_MAP.get(norm);
  if (primary) return primary;
  const alias = EN_ALIAS_MAP.get(norm);
  if (alias) return alias;
  // Also tolerate hyphen/space interchangeability (e.g. `false alarm rate` vs `false-alarm rate`)
  const hyphenToSpace = norm.replace(/-/g, ' ');
  if (hyphenToSpace !== norm) {
    const hit = EN_PRIMARY_MAP.get(hyphenToSpace) ?? EN_ALIAS_MAP.get(hyphenToSpace);
    if (hit) return hit;
  }
  return lookupSymbol(raw);
}

function lookupByZh(raw: string): TermDefinitionRecord | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return ZH_MAP.get(trimmed) ?? null;
}

function synthesizeFromGlossaryEntry(entry: GlossaryEntry): TermDefinitionRecord | null {
  const term = entry.term.trim();
  const expansion = entry.expansion.trim();
  if (!term && !expansion) return null;

  const isSymbol = entry.kind === 'symbol';
  const context = entry.contextSentence.trim();

  let zh: string;
  let en: string;
  if (HAN_RE.test(term) && LATIN_RE.test(expansion)) {
    zh = term;
    en = expansion;
  } else if (HAN_RE.test(expansion) && LATIN_RE.test(term)) {
    zh = expansion;
    en = term;
  } else {
    zh = term || expansion;
    en = expansion || term;
  }

  const pagePrefix = entry.definedPage > 0 ? `论文第 ${entry.definedPage} 页定义的` : '论文中定义的';
  const kindLabel = isSymbol ? '符号' : '缩写/术语';
  const summaryZh =
    term && expansion && term !== expansion
      ? `${pagePrefix}${kindLabel}：${term} 表示 ${expansion}。`
      : `${pagePrefix}${kindLabel}：${term || expansion}。`;

  const enKindLabel = isSymbol ? 'Symbol' : 'Abbreviation/term';
  const enPageClause =
    entry.definedPage > 0 ? `defined on page ${entry.definedPage}` : 'defined in this paper';
  const summaryEn =
    term && expansion && term !== expansion
      ? `${enKindLabel} ${enPageClause}: ${term} stands for ${expansion}.`
      : `${enKindLabel} ${enPageClause}: ${term || expansion}.`;

  const aliasSet = new Set<string>();
  if (term && term !== zh && term !== en) aliasSet.add(term);
  if (expansion && expansion !== zh && expansion !== en) aliasSet.add(expansion);
  const intuitionEn = context && !HAN_RE.test(context) ? context : undefined;

  return {
    id: `glossary:${term || expansion}`,
    zh,
    en,
    domain: isSymbol ? 'math' : 'general',
    summaryZh,
    summaryEn,
    ...(context ? { intuitionZh: context } : {}),
    ...(intuitionEn ? { intuitionEn } : {}),
    ...(aliasSet.size > 0 ? { aliases: Array.from(aliasSet) } : {}),
    isSymbol,
  };
}

/**
 * Pure display-style resolver implementing User Choice 1.1:
 * - `'off'` -> `'none'`
 * - Headings (`isHeading: true`) -> never `'ruby'`; `'underline'` if `enRuby` is present, else `'none'`
 * - `'underline'` -> `'underline'` (dotted underline, zero `<rt>`)
 * - `'all'` -> `'ruby'` when valid ZH+EN pair, else `'underline'`
 * - `'smart'` (default 1.1) -> `'ruby'` ONLY for compact single-word glosses (`enRuby.length <= 10`,
 *   no whitespace, and estimated `<rt>` width `enRuby.length * 0.54 * 0.48 <= baseZh.length * 1.15`);
 *   multi-word or overly wide glosses gracefully downgrade to `'underline'`.
 */
export function resolveTermDisplayStyle(params: ResolveTermDisplayStyleParams): TermDisplayStyle {
  const { mode, isHeading = false } = params;
  if (mode === 'off') return 'none';

  const baseZh = params.baseZh.trim();
  const enRuby = (params.enRuby ?? '').trim();
  if (!baseZh) return 'none';

  if (isHeading) {
    return enRuby.length > 0 ? 'underline' : 'none';
  }

  if (mode === 'underline') {
    return 'underline';
  }

  const validPair = isValidRubyPair(baseZh, enRuby);
  if (mode === 'all') {
    return validPair ? 'ruby' : 'underline';
  }

  // mode === 'smart' (User Choice 1.1)
  if (!validPair) {
    return 'underline';
  }

  const hasWhitespace = /\s/.test(enRuby);
  const estimatedRtWidthEm = enRuby.length * 0.54 * 0.48;
  const maxBaseWidthEm = baseZh.length * 0.92;

  if (!hasWhitespace && enRuby.length <= 10 && estimatedRtWidthEm <= maxBaseWidthEm) {
    return 'ruby';
  }

  return 'underline';
}

/**
 * Instant offline lookup across `ACADEMIC_TERM_DEFINITIONS`, `MATH_SYMBOL_DEFINITIONS`,
 * and per-paper `GlossaryEntry` records.
 */
export function lookupTermDefinition(query: TermLookupQuery): TermDefinitionRecord | null {
  if (!query) return null;

  // 1. Exact termId match (covers all ACADEMIC_TERM_DEFINITIONS & MATH_SYMBOL_DEFINITIONS ids)
  if (query.termId) {
    const tid = query.termId.trim();
    const byId = BY_ID.get(tid) ?? lookupSymbol(tid);
    if (byId) return byId;
  }

  // 2. Explicit math symbol / acronym match (normalizes LaTeX braces, spaces, commands, Unicode subscripts)
  if (query.symbol) {
    const bySym = lookupSymbol(query.symbol) ?? lookupByEn(query.symbol) ?? lookupByZh(query.symbol);
    if (bySym) return bySym;
  }

  // 3. Exact Chinese term / alias match (disambiguates specialized ZH pairs like 查询向量 vs 查询)
  if (query.zh) {
    const byZh = lookupByZh(query.zh);
    if (byZh) return byZh;
  }

  // 4. Case-insensitive English term / alias / symbol match
  if (query.en) {
    const byEn = lookupByEn(query.en);
    if (byEn) return byEn;
  }

  // 5. Fallback to zh as symbol in case a symbol was passed via `zh`
  if (query.zh) {
    const byZhSym = lookupSymbol(query.zh);
    if (byZhSym) return byZhSym;
  }

  // 6. Paper-local glossary entry: link to curated definition if expansion matches, else synthesize cleanly
  if (query.glossaryEntry) {
    const expansion = query.glossaryEntry.expansion.trim();
    if (expansion) {
      const matchedExpansion = lookupByEn(expansion) ?? lookupByZh(expansion);
      if (matchedExpansion) return matchedExpansion;
    } else if (query.glossaryEntry.term.trim()) {
      const term = query.glossaryEntry.term.trim();
      const matchedTerm = lookupSymbol(term) ?? lookupByEn(term) ?? lookupByZh(term);
      if (matchedTerm) return matchedTerm;
    }
    return synthesizeFromGlossaryEntry(query.glossaryEntry);
  }

  return null;
}

const DOMAIN_LABELS: Readonly<Record<TermDomain, { zh: string; en: string }>> = {
  nlp: { zh: '自然语言处理', en: 'NLP' },
  cv: { zh: '计算机视觉', en: 'Computer Vision' },
  physics: { zh: '物理与天体', en: 'Physics' },
  pharma: { zh: '药学与拓扑', en: 'Pharmacology' },
  ee_power: { zh: '电力工程', en: 'Electrical Power' },
  econ: { zh: '能源与经济', en: 'Energy & Econ' },
  math: { zh: '数学符号', en: 'Math & Symbol' },
  general: { zh: '机器学习与统计', en: 'ML & Stats' },
};

export function getDomainLabel(domain: TermDefinitionRecord['domain'], locale: 'zh' | 'en'): string {
  const entry = DOMAIN_LABELS[domain] ?? DOMAIN_LABELS.general;
  return locale === 'en' ? entry.en : entry.zh;
}

/**
 * Formats an English offline summary for a term definition record without leaking
 * Chinese prose: prefers curated `summaryEn`, then synthesizes from an in-paper
 * `GlossaryEntry` when available, and finally falls back to a clean English
 * domain/alias description when `summaryZh` contains Han characters.
 */
export function formatOfflineSummaryEn(
  def: TermDefinitionRecord,
  matchedGlossary?: GlossaryEntry | null,
): string {
  if (def.summaryEn && !HAN_RE.test(def.summaryEn)) {
    return def.summaryEn;
  }
  if (matchedGlossary) {
    const term = matchedGlossary.term.trim();
    const expansion = matchedGlossary.expansion.trim();
    if (term || expansion) {
      const kindLabel = matchedGlossary.kind === 'symbol' ? 'Symbol' : 'Abbreviation/term';
      const pageClause =
        matchedGlossary.definedPage > 0
          ? `defined on page ${matchedGlossary.definedPage}`
          : 'defined in this paper';
      return term && expansion && term !== expansion
        ? `${kindLabel} ${pageClause}: ${term} stands for ${expansion}.`
        : `${kindLabel} ${pageClause}: ${term || expansion}.`;
    }
  }
  if (!HAN_RE.test(def.summaryZh)) {
    return def.summaryZh;
  }
  const domainEn = getDomainLabel(def.domain, 'en');
  const enName = def.en.trim();
  const enAliases = (def.aliases ?? [])
    .map((a) => a.trim())
    .filter(
      (a) =>
        a.length > 0 &&
        !HAN_RE.test(a) &&
        !a.startsWith('\\') &&
        !a.includes('{') &&
        a.toLowerCase() !== enName.toLowerCase(),
    )
    .slice(0, 3);
  const kindText = def.isSymbol ? 'symbol/notation' : 'term';
  const aliasClause = enAliases.length > 0 ? ` (also written as ${enAliases.join(', ')})` : '';
  return `${enName}${aliasClause} — standard ${domainEn} ${kindText}.`;
}

/**
 * Resolves the localized "Core intuition" blurb for a term definition record.
 * In EN mode, returns `intuitionEn` (or non-Han `intuitionZh` from EN glossary
 * context) and omits Chinese-only `intuitionZh` so zero Han characters leak.
 */
export function formatOfflineIntuition(
  def: TermDefinitionRecord,
  locale: 'zh' | 'en',
): string | undefined {
  if (locale === 'en') {
    if (def.intuitionEn && !HAN_RE.test(def.intuitionEn)) {
      return def.intuitionEn;
    }
    if (def.intuitionZh && !HAN_RE.test(def.intuitionZh)) {
      return def.intuitionZh;
    }
    return undefined;
  }
  return def.intuitionZh;
}
