import type { RubyTermMode } from '../domain/desktop';
import type { GlossaryEntry, RichSegment } from '../types/paper';

export interface RubyTermEntry {
  id: string;
  zh: string;
  en: string;
  zhAliases?: readonly string[];
  enAliases?: readonly string[];
  domain?: 'nlp' | 'cv' | 'physics' | 'pharma' | 'econ' | 'general';
  strictBoundary?: boolean;
  /** When true and `sourceText` is provided, requires the English concept or alias to appear in `sourceText`. */
  requireSourceMatch?: boolean;
}

export interface AnnotateRubyOptions {
  mode?: RubyTermMode;
  glossaryMap?: Record<string, GlossaryEntry>;
  sourceText?: string;
  isHeading?: boolean;
  maxPerBlock?: number;
}

/**
 * Curated multi-domain academic ZH <-> EN ruby terminology lexicon (~165 entries)
 * covering NLP/Transformer, CV/ResNet, Physics/LIGO, Pharmacology/TDA, Energy/Econ, and General ML/Stats.
 */
export const ACADEMIC_RUBY_LEXICON: readonly RubyTermEntry[] = [
  // ---------------- NLP / Transformer ----------------
  {
    id: 'token',
    zh: '词元',
    en: 'token',
    zhAliases: ['标记词元'],
    enAliases: ['tokens'],
    domain: 'nlp',
  },
  {
    id: 'tokenization',
    zh: '词元化',
    en: 'tokenization',
    enAliases: ['tokenize', 'tokenizer'],
    domain: 'nlp',
  },
  {
    id: 'subword',
    zh: '子词',
    en: 'subword',
    enAliases: ['subwords', 'byte-pair'],
    domain: 'nlp',
  },
  {
    id: 'scaled-dot-product-attention',
    zh: '缩放点积注意力',
    en: 'scaled dot-product attention',
    zhAliases: ['缩放点积注意力机制'],
    domain: 'nlp',
  },
  {
    id: 'dot-product-attention',
    zh: '点积注意力',
    en: 'dot-product attention',
    zhAliases: ['点乘注意力', '点积注意力机制'],
    domain: 'nlp',
  },
  {
    id: 'additive-attention',
    zh: '加性注意力',
    en: 'additive attention',
    zhAliases: ['加性注意力机制'],
    domain: 'nlp',
  },
  {
    id: 'multi-head-attention',
    zh: '多头注意力',
    en: 'multi-head attention',
    zhAliases: ['多头注意力机制'],
    domain: 'nlp',
  },
  {
    id: 'self-attention',
    zh: '自注意力',
    en: 'self-attention',
    zhAliases: ['自注意力机制', '内部注意力'],
    enAliases: ['intra-attention'],
    domain: 'nlp',
  },
  {
    id: 'cross-attention',
    zh: '交叉注意力',
    en: 'cross-attention',
    zhAliases: ['编码器-解码器注意力'],
    domain: 'nlp',
  },
  {
    id: 'attention',
    zh: '注意力机制',
    en: 'attention',
    zhAliases: ['注意力'],
    domain: 'nlp',
  },
  {
    id: 'attention-weight',
    zh: '注意力权重',
    en: 'attention weight',
    enAliases: ['attention weights'],
    domain: 'nlp',
  },
  {
    id: 'feed-forward-network',
    zh: '前馈网络',
    en: 'feed-forward network',
    zhAliases: ['前馈神经网络', '逐位置前馈网络'],
    enAliases: ['feed-forward', 'FFN'],
    domain: 'nlp',
  },
  {
    id: 'positional-encoding',
    zh: '位置编码',
    en: 'positional encoding',
    enAliases: ['positional encodings'],
    domain: 'nlp',
  },
  {
    id: 'layer-normalization',
    zh: '层归一化',
    en: 'layer normalization',
    enAliases: ['LayerNorm'],
    domain: 'nlp',
  },
  {
    id: 'residual-connection',
    zh: '残差连接',
    en: 'residual connection',
    enAliases: ['residual connections'],
    domain: 'nlp',
  },
  {
    id: 'encoder',
    zh: '编码器',
    en: 'encoder',
    enAliases: ['encoders'],
    domain: 'nlp',
  },
  {
    id: 'decoder',
    zh: '解码器',
    en: 'decoder',
    enAliases: ['decoders'],
    domain: 'nlp',
  },
  {
    id: 'embedding',
    zh: '嵌入',
    en: 'embedding',
    zhAliases: ['词嵌入', '嵌入向量', '嵌入层'],
    enAliases: ['embeddings'],
    domain: 'nlp',
  },
  {
    id: 'vanishing-gradient',
    zh: '梯度消失',
    en: 'vanishing gradient',
    enAliases: ['vanishing gradients', 'small gradients'],
    domain: 'nlp',
  },
  {
    id: 'gradient',
    zh: '梯度',
    en: 'gradient',
    enAliases: ['gradients'],
    domain: 'nlp',
  },
  {
    id: 'query-vector',
    zh: '查询向量',
    en: 'query',
    zhAliases: ['查询矩阵'],
    enAliases: ['queries'],
    domain: 'nlp',
  },
  {
    id: 'key-vector',
    zh: '键向量',
    en: 'key',
    zhAliases: ['键矩阵'],
    enAliases: ['keys'],
    domain: 'nlp',
  },
  {
    id: 'value-vector',
    zh: '值向量',
    en: 'value',
    zhAliases: ['值矩阵'],
    enAliases: ['values'],
    domain: 'nlp',
  },
  {
    id: 'key-value',
    zh: '键值对',
    en: 'key-value',
    enAliases: ['keys and values'],
    domain: 'nlp',
  },
  {
    id: 'query',
    zh: '查询',
    en: 'query',
    enAliases: ['queries'],
    domain: 'nlp',
    requireSourceMatch: true,
  },
  {
    id: 'key',
    zh: '键',
    en: 'key',
    enAliases: ['keys'],
    domain: 'nlp',
    strictBoundary: true,
    requireSourceMatch: true,
  },
  {
    id: 'value',
    zh: '值',
    en: 'value',
    enAliases: ['values'],
    domain: 'nlp',
    strictBoundary: true,
    requireSourceMatch: true,
  },
  {
    id: 'weight',
    zh: '权重',
    en: 'weight',
    enAliases: ['weights'],
    domain: 'nlp',
    requireSourceMatch: true,
  },
  {
    id: 'softmax',
    zh: '归一化指数',
    en: 'softmax',
    domain: 'nlp',
  },
  {
    id: 'beam-search',
    zh: '束搜索',
    en: 'beam search',
    zhAliases: ['集束搜索'],
    domain: 'nlp',
  },
  {
    id: 'dropout',
    zh: '丢弃法',
    en: 'dropout',
    zhAliases: ['残差丢弃', '随机丢弃'],
    domain: 'nlp',
  },
  {
    id: 'perplexity',
    zh: '困惑度',
    en: 'perplexity',
    domain: 'nlp',
  },
  {
    id: 'throughput',
    zh: '吞吐量',
    en: 'throughput',
    domain: 'nlp',
  },
  {
    id: 'fine-tuning',
    zh: '微调',
    en: 'fine-tuning',
    zhAliases: ['指令微调'],
    enAliases: ['fine-tune', 'finetuning'],
    domain: 'nlp',
  },
  {
    id: 'inference',
    zh: '推理',
    en: 'inference',
    domain: 'nlp',
    requireSourceMatch: true,
  },
  {
    id: 'pre-training',
    zh: '预训练',
    en: 'pre-training',
    enAliases: ['pretraining', 'pre-trained'],
    domain: 'nlp',
  },
  {
    id: 'hidden-layer',
    zh: '隐藏层',
    en: 'hidden layer',
    zhAliases: ['隐层'],
    enAliases: ['hidden layers'],
    domain: 'nlp',
  },
  {
    id: 'matrix-multiplication',
    zh: '矩阵乘法',
    en: 'matrix multiplication',
    domain: 'nlp',
  },
  {
    id: 'warmup',
    zh: '热身',
    en: 'warmup',
    zhAliases: ['学习率热身'],
    enAliases: ['warm-up', 'warmup_steps'],
    domain: 'nlp',
    requireSourceMatch: true,
  },
  {
    id: 'scaling-factor',
    zh: '缩放因子',
    en: 'scaling factor',
    domain: 'nlp',
  },
  {
    id: 'compatibility-function',
    zh: '兼容性函数',
    en: 'compatibility function',
    domain: 'nlp',
  },
  {
    id: 'sequence-transduction',
    zh: '序列转导',
    en: 'sequence transduction',
    domain: 'nlp',
  },
  {
    id: 'auto-regressive',
    zh: '自回归',
    en: 'auto-regressive',
    enAliases: ['autoregressive'],
    domain: 'nlp',
  },
  {
    id: 'label-smoothing',
    zh: '标签平滑',
    en: 'label smoothing',
    domain: 'nlp',
  },
  {
    id: 'constituency-parsing',
    zh: '成分句法分析',
    en: 'constituency parsing',
    domain: 'nlp',
  },
  {
    id: 'long-range-dependency',
    zh: '长程依赖',
    en: 'long-range dependency',
    zhAliases: ['长距离依赖'],
    enAliases: ['long-range dependencies'],
    domain: 'nlp',
  },
  {
    id: 'recurrence',
    zh: '循环神经网络',
    en: 'recurrence',
    zhAliases: ['循环网络'],
    enAliases: ['recurrent', 'RNN'],
    domain: 'nlp',
  },
  {
    id: 'masking',
    zh: '掩码',
    en: 'masking',
    zhAliases: ['因果掩码'],
    enAliases: ['mask', 'masked'],
    domain: 'nlp',
    requireSourceMatch: true,
  },

  // ---------------- CV / ResNet ----------------
  {
    id: 'residual-network',
    zh: '残差网络',
    en: 'residual network',
    zhAliases: ['深度残差网络'],
    enAliases: ['residual networks', 'ResNet'],
    domain: 'cv',
  },
  {
    id: 'residual-learning',
    zh: '残差学习',
    en: 'residual learning',
    domain: 'cv',
  },
  {
    id: 'residual-block',
    zh: '残差块',
    en: 'residual block',
    zhAliases: ['残差单元'],
    enAliases: ['residual blocks', 'building block'],
    domain: 'cv',
  },
  {
    id: 'shortcut-connection',
    zh: '捷径连接',
    en: 'shortcut connection',
    zhAliases: ['快捷连接', '跳跃连接'],
    enAliases: ['shortcut connections', 'skip connection'],
    domain: 'cv',
  },
  {
    id: 'identity-mapping',
    zh: '恒等映射',
    en: 'identity mapping',
    enAliases: ['identity mappings', 'identity shortcut'],
    domain: 'cv',
  },
  {
    id: 'degradation',
    zh: '退化问题',
    en: 'degradation',
    zhAliases: ['性能退化'],
    domain: 'cv',
  },
  {
    id: 'batch-normalization',
    zh: '批归一化',
    en: 'batch normalization',
    zhAliases: ['批量归一化'],
    enAliases: ['BatchNorm', 'BN'],
    domain: 'cv',
  },
  {
    id: 'convolutional-layer',
    zh: '卷积层',
    en: 'convolutional layer',
    zhAliases: ['卷积神经网络'],
    enAliases: ['convolutional layers', 'convolution', 'convolutions'],
    domain: 'cv',
  },
  {
    id: 'bottleneck',
    zh: '瓶颈结构',
    en: 'bottleneck',
    zhAliases: ['瓶颈设计', '瓶颈块'],
    domain: 'cv',
  },
  {
    id: 'feature-map',
    zh: '特征图',
    en: 'feature map',
    enAliases: ['feature maps'],
    domain: 'cv',
  },
  {
    id: 'receptive-field',
    zh: '感受野',
    en: 'receptive field',
    enAliases: ['receptive fields'],
    domain: 'cv',
  },
  {
    id: 'pooling',
    zh: '池化',
    en: 'pooling',
    zhAliases: ['池化层', '平均池化', '最大池化'],
    domain: 'cv',
  },
  {
    id: 'ablation',
    zh: '消融实验',
    en: 'ablation',
    zhAliases: ['消融研究', '消融分析'],
    domain: 'cv',
  },
  {
    id: 'image-classification',
    zh: '图像分类',
    en: 'image classification',
    domain: 'cv',
  },
  {
    id: 'object-detection',
    zh: '目标检测',
    en: 'object detection',
    domain: 'cv',
  },
  {
    id: 'semantic-segmentation',
    zh: '语义分割',
    en: 'semantic segmentation',
    domain: 'cv',
  },
  {
    id: 'generalization',
    zh: '泛化',
    en: 'generalization',
    zhAliases: ['泛化能力', '泛化性能'],
    enAliases: ['generalize'],
    domain: 'cv',
  },
  {
    id: 'overfitting',
    zh: '过拟合',
    en: 'overfitting',
    domain: 'cv',
  },
  {
    id: 'sgd',
    zh: '随机梯度下降',
    en: 'SGD',
    enAliases: ['stochastic gradient descent'],
    domain: 'cv',
  },
  {
    id: 'mini-batch',
    zh: '小批量',
    en: 'mini-batch',
    enAliases: ['minibatch'],
    domain: 'cv',
  },
  {
    id: 'weight-decay',
    zh: '权重衰减',
    en: 'weight decay',
    domain: 'cv',
  },
  {
    id: 'momentum',
    zh: '动量',
    en: 'momentum',
    domain: 'cv',
    requireSourceMatch: true,
  },
  {
    id: 'data-augmentation',
    zh: '数据增强',
    en: 'data augmentation',
    domain: 'cv',
  },
  {
    id: 'backpropagation',
    zh: '反向传播',
    en: 'backpropagation',
    domain: 'cv',
  },
  {
    id: 'activation-function',
    zh: '激活函数',
    en: 'activation function',
    enAliases: ['activation'],
    domain: 'cv',
  },
  {
    id: 'stride',
    zh: '步幅',
    en: 'stride',
    domain: 'cv',
    requireSourceMatch: true,
  },

  // ---------------- Physics / LIGO ----------------
  {
    id: 'gravitational-wave',
    zh: '引力波',
    en: 'gravitational wave',
    enAliases: ['gravitational waves', 'gravitational-wave'],
    domain: 'physics',
  },
  {
    id: 'binary-black-hole-merger',
    zh: '双黑洞并合',
    en: 'binary black hole merger',
    zhAliases: ['双黑洞合并', '双黑洞系统'],
    enAliases: ['binary black hole', 'BBH'],
    domain: 'physics',
  },
  {
    id: 'interferometer',
    zh: '干涉仪',
    en: 'interferometer',
    zhAliases: ['激光干涉仪'],
    enAliases: ['interferometers', 'interferometric'],
    domain: 'physics',
  },
  {
    id: 'strain',
    zh: '应变',
    en: 'strain',
    domain: 'physics',
    requireSourceMatch: true,
  },
  {
    id: 'numerical-relativity',
    zh: '数值相对论',
    en: 'numerical relativity',
    domain: 'physics',
  },
  {
    id: 'general-relativity',
    zh: '广义相对论',
    en: 'general relativity',
    domain: 'physics',
  },
  {
    id: 'matched-filtering',
    zh: '匹配滤波',
    en: 'matched filtering',
    enAliases: ['matched-filter', 'matched filter'],
    domain: 'physics',
  },
  {
    id: 'false-alarm-rate',
    zh: '误报率',
    en: 'false-alarm rate',
    enAliases: ['false alarm rate'],
    domain: 'physics',
  },
  {
    id: 'snr',
    zh: '信噪比',
    en: 'SNR',
    enAliases: ['signal-to-noise ratio'],
    domain: 'physics',
  },
  {
    id: 'spectrogram',
    zh: '频谱图',
    en: 'spectrogram',
    zhAliases: ['时频谱图'],
    enAliases: ['time-frequency'],
    domain: 'physics',
  },
  {
    id: 'chirp-mass',
    zh: '啁啾质量',
    en: 'chirp mass',
    domain: 'physics',
  },
  {
    id: 'luminosity-distance',
    zh: '光度距离',
    en: 'luminosity distance',
    domain: 'physics',
  },
  {
    id: 'redshift',
    zh: '红移',
    en: 'redshift',
    domain: 'physics',
  },
  {
    id: 'thermal-noise',
    zh: '热噪声',
    en: 'thermal noise',
    domain: 'physics',
  },
  {
    id: 'quantum-noise',
    zh: '量子噪声',
    en: 'quantum noise',
    domain: 'physics',
  },
  {
    id: 'shot-noise',
    zh: '散粒噪声',
    en: 'shot noise',
    domain: 'physics',
  },
  {
    id: 'seismic-noise',
    zh: '地震噪声',
    en: 'seismic noise',
    domain: 'physics',
  },
  {
    id: 'fabry-perot-cavity',
    zh: '法布里-珀罗腔',
    en: 'Fabry-Pérot cavity',
    zhAliases: ['法布里珀罗腔'],
    enAliases: ['Fabry-Perot'],
    domain: 'physics',
  },
  {
    id: 'event-horizon',
    zh: '事件视界',
    en: 'event horizon',
    domain: 'physics',
  },
  {
    id: 'ringdown',
    zh: '铃宕',
    en: 'ringdown',
    zhAliases: ['衰荡'],
    domain: 'physics',
  },
  {
    id: 'inspiral',
    zh: '旋进',
    en: 'inspiral',
    domain: 'physics',
  },
  {
    id: 'polarization',
    zh: '偏振',
    en: 'polarization',
    domain: 'physics',
  },
  {
    id: 'waveform',
    zh: '波形',
    en: 'waveform',
    enAliases: ['waveforms'],
    domain: 'physics',
  },
  {
    id: 'detector',
    zh: '探测器',
    en: 'detector',
    enAliases: ['detectors'],
    domain: 'physics',
  },
  {
    id: 'solar-mass',
    zh: '太阳质量',
    en: 'solar mass',
    enAliases: ['solar masses'],
    domain: 'physics',
  },
  {
    id: 'black-hole',
    zh: '黑洞',
    en: 'black hole',
    enAliases: ['black holes'],
    domain: 'physics',
  },
  {
    id: 'quadrupole',
    zh: '四极矩',
    en: 'quadrupole',
    domain: 'physics',
  },

  // ---------------- Bio / Pharma / Topological-PK ----------------
  {
    id: 'pharmacokinetics',
    zh: '药代动力学',
    en: 'pharmacokinetics',
    zhAliases: ['药物代谢动力学'],
    enAliases: ['pharmacokinetic', 'PK'],
    domain: 'pharma',
  },
  {
    id: 'pharmacodynamics',
    zh: '药效动力学',
    en: 'pharmacodynamics',
    enAliases: ['pharmacodynamic', 'PD'],
    domain: 'pharma',
  },
  {
    id: 'persistent-homology',
    zh: '持续同调',
    en: 'persistent homology',
    domain: 'pharma',
  },
  {
    id: 'topological-data-analysis',
    zh: '拓扑数据分析',
    en: 'topological data analysis',
    enAliases: ['TDA'],
    domain: 'pharma',
  },
  {
    id: 'delay-embedding',
    zh: '延迟嵌入',
    en: 'delay embedding',
    zhAliases: ['时间延迟嵌入'],
    enAliases: ['time-delay embedding'],
    domain: 'pharma',
  },
  {
    id: 'enterohepatic-circulation',
    zh: '肠肝循环',
    en: 'enterohepatic circulation',
    enAliases: ['EHC'],
    domain: 'pharma',
  },
  {
    id: 'plasma-concentration',
    zh: '血药浓度',
    en: 'plasma concentration',
    zhAliases: ['血浆浓度'],
    enAliases: ['drug concentration'],
    domain: 'pharma',
  },
  {
    id: 'compartmental-model',
    zh: '房室模型',
    en: 'compartmental model',
    zhAliases: ['隔室模型'],
    enAliases: ['compartmental models'],
    domain: 'pharma',
  },
  {
    id: 'bioavailability',
    zh: '生物利用度',
    en: 'bioavailability',
    domain: 'pharma',
  },
  {
    id: 'clearance',
    zh: '清除率',
    en: 'clearance',
    domain: 'pharma',
  },
  {
    id: 'half-life',
    zh: '半衰期',
    en: 'half-life',
    domain: 'pharma',
  },
  {
    id: 'phase-space',
    zh: '相空间',
    en: 'phase space',
    domain: 'pharma',
  },
  {
    id: 'topological-feature',
    zh: '拓扑特征',
    en: 'topological feature',
    enAliases: ['topological features'],
    domain: 'pharma',
  },
  {
    id: 'betti-number',
    zh: '贝蒂数',
    en: 'Betti number',
    enAliases: ['Betti numbers'],
    domain: 'pharma',
  },
  {
    id: 'persistence-diagram',
    zh: '持续图',
    en: 'persistence diagram',
    enAliases: ['persistence diagrams'],
    domain: 'pharma',
  },
  {
    id: 'connected-component',
    zh: '连通分量',
    en: 'connected component',
    enAliases: ['connected components'],
    domain: 'pharma',
  },
  {
    id: 'bottleneck-distance',
    zh: '瓶颈距离',
    en: 'bottleneck distance',
    domain: 'pharma',
  },
  {
    id: 'wasserstein-distance',
    zh: '瓦瑟斯坦距离',
    en: 'Wasserstein distance',
    domain: 'pharma',
  },
  {
    id: 'noise-gradient',
    zh: '噪声梯度',
    en: 'noise gradient',
    domain: 'pharma',
  },
  {
    id: 'sampling-density',
    zh: '采样密度',
    en: 'sampling density',
    domain: 'pharma',
  },
  {
    id: 'sparse-sampling',
    zh: '稀疏采样',
    en: 'sparse sampling',
    domain: 'pharma',
  },
  {
    id: 'attractor',
    zh: '吸引子',
    en: 'attractor',
    enAliases: ['attractors'],
    domain: 'pharma',
  },
  {
    id: 'simplicial-complex',
    zh: '单纯复形',
    en: 'simplicial complex',
    domain: 'pharma',
  },

  // ---------------- Econ / Energy ----------------
  {
    id: 'wholesale-market',
    zh: '批发市场',
    en: 'wholesale market',
    enAliases: ['wholesale electricity market'],
    domain: 'econ',
  },
  {
    id: 'wholesale-price',
    zh: '批发价格',
    en: 'wholesale price',
    zhAliases: ['批发电价'],
    enAliases: ['wholesale prices'],
    domain: 'econ',
  },
  {
    id: 'grid-reinforcement',
    zh: '电网扩容',
    en: 'grid reinforcement',
    zhAliases: ['电网加固'],
    domain: 'econ',
  },
  {
    id: 'transmission-congestion',
    zh: '输电拥堵',
    en: 'transmission congestion',
    zhAliases: ['输电阻塞', '边际拥堵'],
    domain: 'econ',
  },
  {
    id: 'lmp',
    zh: '节点边际电价',
    en: 'LMP',
    enAliases: ['locational marginal price', 'locational marginal pricing'],
    domain: 'econ',
  },
  {
    id: 'retail-tariff',
    zh: '零售电价',
    en: 'retail tariff',
    enAliases: ['retail tariffs', 'retail price'],
    domain: 'econ',
  },
  {
    id: 'residential-tariff',
    zh: '居民电价',
    en: 'residential tariff',
    enAliases: ['residential electricity price'],
    domain: 'econ',
  },
  {
    id: 'retail-provider',
    zh: '售电商',
    en: 'retail provider',
    zhAliases: ['零售电供应商'],
    enAliases: ['retail electric provider', 'REP'],
    domain: 'econ',
  },
  {
    id: 'peak-demand',
    zh: '峰值负荷',
    en: 'peak demand',
    zhAliases: ['峰值需求'],
    enAliases: ['peak load'],
    domain: 'econ',
  },
  {
    id: 'monte-carlo',
    zh: '蒙特卡洛模拟',
    en: 'Monte Carlo',
    zhAliases: ['蒙特卡洛'],
    domain: 'econ',
  },
  {
    id: 'hedge-ratio',
    zh: '对冲比例',
    en: 'hedge ratio',
    domain: 'econ',
  },
  {
    id: 'data-center',
    zh: '数据中心',
    en: 'data center',
    enAliases: ['data centers', 'datacenter'],
    domain: 'econ',
  },
  {
    id: 'capex',
    zh: '资本支出',
    en: 'CapEx',
    enAliases: ['capital expenditure'],
    domain: 'econ',
  },
  {
    id: 'opex',
    zh: '运维成本',
    en: 'OpEx',
    zhAliases: ['运营支出'],
    enAliases: ['operating expenditure'],
    domain: 'econ',
  },
  {
    id: 'regulated-transmission',
    zh: '管制输电',
    en: 'regulated transmission',
    domain: 'econ',
  },
  {
    id: 'capacity-cost',
    zh: '容量成本',
    en: 'capacity cost',
    enAliases: ['capacity costs'],
    domain: 'econ',
  },
  {
    id: 'load-forecast',
    zh: '负荷预测',
    en: 'load forecast',
    enAliases: ['load forecasting'],
    domain: 'econ',
  },
  {
    id: 'load-profile',
    zh: '负荷曲线',
    en: 'load profile',
    domain: 'econ',
  },
  {
    id: 'generation-cost',
    zh: '发电成本',
    en: 'generation cost',
    enAliases: ['generation costs'],
    domain: 'econ',
  },
  {
    id: 'price-cap',
    zh: '电价上限',
    en: 'price cap',
    zhAliases: ['价格上限'],
    domain: 'econ',
  },
  {
    id: 'default-probability',
    zh: '违约概率',
    en: 'default probability',
    domain: 'econ',
  },
  {
    id: 'marginal-cost',
    zh: '边际成本',
    en: 'marginal cost',
    domain: 'econ',
  },
  {
    id: 'electricity-market',
    zh: '电力市场',
    en: 'electricity market',
    domain: 'econ',
  },
  {
    id: 'demand-response',
    zh: '需求响应',
    en: 'demand response',
    domain: 'econ',
  },
  {
    id: 'renewable-energy',
    zh: '可再生能源',
    en: 'renewable energy',
    domain: 'econ',
  },

  // ---------------- General Academic / ML / Stats ----------------
  {
    id: 'confidence-interval',
    zh: '置信区间',
    en: 'confidence interval',
    enAliases: ['confidence intervals'],
    domain: 'general',
  },
  {
    id: 'standard-deviation',
    zh: '标准差',
    en: 'standard deviation',
    domain: 'general',
  },
  {
    id: 'variance',
    zh: '方差',
    en: 'variance',
    domain: 'general',
    requireSourceMatch: true,
  },
  {
    id: 'regularization',
    zh: '正则化',
    en: 'regularization',
    domain: 'general',
  },
  {
    id: 'convergence',
    zh: '收敛性',
    en: 'convergence',
    domain: 'general',
  },
  {
    id: 'hyperparameter',
    zh: '超参数',
    en: 'hyperparameter',
    enAliases: ['hyperparameters'],
    domain: 'general',
  },
  {
    id: 'computational-complexity',
    zh: '计算复杂度',
    en: 'computational complexity',
    domain: 'general',
  },
  {
    id: 'loss-function',
    zh: '损失函数',
    en: 'loss function',
    domain: 'general',
  },
  {
    id: 'objective-function',
    zh: '目标函数',
    en: 'objective function',
    domain: 'general',
  },
  {
    id: 'optimization',
    zh: '优化算法',
    en: 'optimization',
    domain: 'general',
  },
  {
    id: 'neural-network',
    zh: '神经网络',
    en: 'neural network',
    enAliases: ['neural networks'],
    domain: 'general',
  },
  {
    id: 'deep-learning',
    zh: '深度学习',
    en: 'deep learning',
    domain: 'general',
  },
  {
    id: 'machine-learning',
    zh: '机器学习',
    en: 'machine learning',
    domain: 'general',
  },
  {
    id: 'baseline',
    zh: '基线模型',
    en: 'baseline',
    enAliases: ['baselines'],
    domain: 'general',
  },
  {
    id: 'benchmark',
    zh: '基准测试',
    en: 'benchmark',
    enAliases: ['benchmarks'],
    domain: 'general',
  },
  {
    id: 'cross-validation',
    zh: '交叉验证',
    en: 'cross-validation',
    domain: 'general',
  },
  {
    id: 'learning-rate',
    zh: '学习率',
    en: 'learning rate',
    domain: 'general',
  },
  {
    id: 'eigenvalue',
    zh: '特征值',
    en: 'eigenvalue',
    enAliases: ['eigenvalues'],
    domain: 'general',
  },
  {
    id: 'probability-distribution',
    zh: '概率分布',
    en: 'probability distribution',
    domain: 'general',
  },
  {
    id: 'maximum-likelihood',
    zh: '最大似然',
    en: 'maximum likelihood',
    domain: 'general',
  },
  {
    id: 'posterior-distribution',
    zh: '后验分布',
    en: 'posterior distribution',
    domain: 'general',
  },
  {
    id: 'prior-distribution',
    zh: '先验分布',
    en: 'prior distribution',
    domain: 'general',
  },
  {
    id: 'dimensionality-reduction',
    zh: '降维',
    en: 'dimensionality reduction',
    domain: 'general',
  },
  {
    id: 'time-series',
    zh: '时间序列',
    en: 'time series',
    domain: 'general',
  },
  {
    id: 'stochastic-process',
    zh: '随机过程',
    en: 'stochastic process',
    domain: 'general',
  },
  {
    id: 'gaussian-distribution',
    zh: '高斯分布',
    en: 'Gaussian distribution',
    domain: 'general',
  },
];

interface SurfaceCandidate {
  surface: string;
  entry: RubyTermEntry;
  glossaryEntry?: GlossaryEntry;
}

const HAN_RE = /\p{Script=Han}/u;
const LATIN_RE = /[A-Za-z]/;
const ENUM_LEFT_BOUNDARY_RE = /[、，,和与及的（(\s]/;
const ENUM_RIGHT_BOUNDARY_RE = /[、，,和与及）)。；;：\s]/;
const QKV_CONTEXT_RE = /(?:查询|注意|键|值|向量|矩阵)/;
const KEY_BAD_PREV_RE = /[关主按热快外化双单共氢离配药琴右左]/;
const KEY_BAD_NEXT_RE = /[盘位词入槽合]/;
const VALUE_BAD_NEXT_RE = /[得班守钱]/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isValidRubyPair(zh: string, en: string): boolean {
  if (!zh || !en) return false;
  if (!HAN_RE.test(zh) || !LATIN_RE.test(en)) return false;
  return zh.trim().toLowerCase() !== en.trim().toLowerCase();
}

/**
 * Pure Choice 1.1 display-style resolver mirrored from `termDefinitions.resolveTermDisplayStyle`
 * (kept local here to avoid a circular ESM initialization cycle since `termDefinitions.ts`
 * eagerly iterates `ACADEMIC_RUBY_LEXICON` at module load).
 */
function resolveSegmentDisplayStyle(
  baseZh: string,
  enRuby: string | undefined,
  mode: RubyTermMode,
  isHeading: boolean,
): 'ruby' | 'underline' | 'none' {
  if (mode === 'off') return 'none';
  const trimmedBase = baseZh.trim();
  const trimmedRuby = (enRuby ?? '').trim();
  if (!trimmedBase) return 'none';
  if (isHeading) return trimmedRuby.length > 0 ? 'underline' : 'none';
  if (mode === 'underline') return 'underline';

  const validPair = isValidRubyPair(trimmedBase, trimmedRuby);
  if (mode === 'all') return validPair ? 'ruby' : 'underline';
  if (!validPair) return 'underline';

  const hasWhitespace = /\s/.test(trimmedRuby);
  const estimatedRtWidthEm = trimmedRuby.length * 0.54 * 0.48;
  const maxBaseWidthEm = trimmedBase.length * 0.92;
  if (!hasWhitespace && trimmedRuby.length <= 10 && estimatedRtWidthEm <= maxBaseWidthEm) {
    return 'ruby';
  }
  return 'underline';
}

function sourceContainsConcept(sourceLower: string, entry: RubyTermEntry): boolean {
  if (!sourceLower) return false;
  const probes = [entry.en, ...(entry.enAliases ?? [])];
  for (const probe of probes) {
    const clean = probe.trim().toLowerCase();
    if (!clean) continue;
    const flex = escapeRegex(clean).replace(/\\[- ]/g, '[-\\s]+');
    const re = new RegExp(`(?<![a-z0-9])${flex}(?:s|es)?(?![a-z0-9])`, 'i');
    if (re.test(sourceLower)) return true;
  }
  return false;
}

function passesStrictBoundary(text: string, start: number, end: number, surface: string): boolean {
  if (surface.length > 1) return true;
  const prev = start > 0 ? text[start - 1] : '';
  const next = end < text.length ? text[end] : '';

  if (surface === '键') {
    if (prev && KEY_BAD_PREV_RE.test(prev)) return false;
    if (next && KEY_BAD_NEXT_RE.test(next)) return false;
    // Allow explicit Q/K/V enumerations: "查询、键与值", "键与值", "键和值", "键、值"
    const before2 = text.slice(Math.max(0, start - 3), start);
    const after2 = text.slice(end, Math.min(text.length, end + 3));
    if (/^[与和、及]值/.test(after2)) return true;
    if (/查询[、，,与和及]$/.test(before2) && (!next || ENUM_RIGHT_BOUNDARY_RE.test(next))) {
      return true;
    }
    return false;
  }

  if (surface === '值') {
    if (next && VALUE_BAD_NEXT_RE.test(next)) return false;
    // Only match standalone "值" when immediately paired with "键" ("键与值", "键和值", "键、值")
    // so compound words like "数值", "阈值", "均值", "峰值", "特征值" are NEVER mis-annotated.
    const before3 = text.slice(Math.max(0, start - 3), start);
    return /键[与和、及]$/.test(before3);
  }

  const leftOk = !prev || ENUM_LEFT_BOUNDARY_RE.test(prev);
  const rightOk = !next || ENUM_RIGHT_BOUNDARY_RE.test(next);
  if (!leftOk || !rightOk) return false;

  const windowStart = Math.max(0, start - 8);
  const windowEnd = Math.min(text.length, end + 8);
  const contextWindow = text.slice(windowStart, start) + text.slice(end, windowEnd);
  return QKV_CONTEXT_RE.test(contextWindow);
}

// Pre-build static surface candidates indexed by first character for <0.1ms per-block matching.
const STATIC_CANDIDATES: SurfaceCandidate[] = [];
for (const entry of ACADEMIC_RUBY_LEXICON) {
  if (!isValidRubyPair(entry.zh, entry.en)) continue;
  const surfaces = [entry.zh, ...(entry.zhAliases ?? [])];
  const seenSurface = new Set<string>();
  for (const surface of surfaces) {
    if (!surface || seenSurface.has(surface) || !HAN_RE.test(surface)) continue;
    seenSurface.add(surface);
    STATIC_CANDIDATES.push({ surface, entry });
  }
}
STATIC_CANDIDATES.sort((a, b) => b.surface.length - a.surface.length);

function buildCandidateIndex(
  glossaryMap?: Record<string, GlossaryEntry>,
): Map<string, SurfaceCandidate[]> {
  const index = new Map<string, SurfaceCandidate[]>();

  // Map normalized English expansion/term -> paper GlossaryEntry for linking
  const glossaryByEn = new Map<string, GlossaryEntry>();
  const dynamicCandidates: SurfaceCandidate[] = [];

  if (glossaryMap) {
    for (const gEntry of Object.values(glossaryMap)) {
      if (!gEntry) continue;
      if (gEntry.term) glossaryByEn.set(gEntry.term.trim().toLowerCase(), gEntry);
      if (gEntry.expansion) glossaryByEn.set(gEntry.expansion.trim().toLowerCase(), gEntry);

      // If paper glossary explicitly pairs a Chinese term with English expansion (or vice versa)
      if (HAN_RE.test(gEntry.term) && LATIN_RE.test(gEntry.expansion)) {
        dynamicCandidates.push({
          surface: gEntry.term.trim(),
          entry: {
            id: `glossary:${gEntry.term.trim()}`,
            zh: gEntry.term.trim(),
            en: gEntry.expansion.trim(),
            domain: 'general',
          },
          glossaryEntry: gEntry,
        });
      } else if (HAN_RE.test(gEntry.expansion) && LATIN_RE.test(gEntry.term)) {
        dynamicCandidates.push({
          surface: gEntry.expansion.trim(),
          entry: {
            id: `glossary:${gEntry.term.trim()}`,
            zh: gEntry.expansion.trim(),
            en: gEntry.term.trim(),
            domain: 'general',
          },
          glossaryEntry: gEntry,
        });
      }
    }
  }

  const pushCandidate = (cand: SurfaceCandidate) => {
    const ch = cand.surface[0];
    if (!ch) return;
    let bucket = index.get(ch);
    if (!bucket) {
      bucket = [];
      index.set(ch, bucket);
    }
    bucket.push(cand);
  };

  for (const dyn of dynamicCandidates) {
    pushCandidate(dyn);
  }

  for (const cand of STATIC_CANDIDATES) {
    let linked: GlossaryEntry | undefined;
    if (glossaryByEn.size > 0) {
      linked = glossaryByEn.get(cand.entry.en.toLowerCase());
      if (!linked && cand.entry.enAliases) {
        for (const alias of cand.entry.enAliases) {
          linked = glossaryByEn.get(alias.toLowerCase());
          if (linked) break;
        }
      }
    }
    pushCandidate(linked ? { ...cand, glossaryEntry: linked } : cand);
  }

  // Sort every bucket longest-surface-first (prefer glossary-linked on tie)
  for (const bucket of index.values()) {
    bucket.sort((a, b) => {
      if (b.surface.length !== a.surface.length) return b.surface.length - a.surface.length;
      return Number(Boolean(b.glossaryEntry)) - Number(Boolean(a.glossaryEntry));
    });
  }

  return index;
}

/**
 * Strips ruby annotations back to plain merged text segments (while preserving citations,
 * math spans, and glossary segments without `ruby`), allowing fast idempotent live mode toggles.
 * When `onlyAutoGenerated` is true, explicit LLM-tagged ruby segments (without `termId`) are preserved.
 */
export function stripRubySegments(
  segments: RichSegment[],
  onlyAutoGenerated = false,
): RichSegment[] {
  const hasMatchingRuby = segments.some(
    (seg) =>
      (seg.kind === 'ruby' && (!onlyAutoGenerated || Boolean(seg.termId))) ||
      (seg.kind === 'glossary' && (Boolean(seg.ruby) || seg.displayStyle !== undefined)),
  );
  if (!hasMatchingRuby) return segments;

  const out: RichSegment[] = [];
  for (const seg of segments) {
    if (seg.kind === 'ruby' && (!onlyAutoGenerated || Boolean(seg.termId))) {
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'text') {
        prev.text += seg.text;
      } else {
        out.push({ kind: 'text', text: seg.text });
      }
    } else if (seg.kind === 'glossary' && (seg.ruby || seg.displayStyle !== undefined)) {
      const { ruby: _dropped, displayStyle: _droppedStyle, ...rest } = seg;
      void _dropped;
      void _droppedStyle;
      out.push(rest);
    } else if (seg.kind === 'text') {
      if (!seg.text) continue;
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'text') {
        prev.text += seg.text;
      } else {
        out.push({ kind: 'text', text: seg.text });
      }
    } else {
      out.push(seg);
    }
  }
  return out;
}

interface PendingMatch {
  segIndex: number;
  start: number;
  end: number;
  surface: string;
  entry: RubyTermEntry;
  glossaryEntry?: GlossaryEntry;
  sourceMatched: boolean;
  order: number;
}

/**
 * Post-restoration academic ruby annotator (Choice 1.1).
 * - `mode === 'off'`: returns segments untouched (or strips prior ruby if re-toggling from smart/underline/all to off).
 * - `mode === 'smart'` (default): longest-match-first, at most once per distinct `termId` per block,
 *   advancing past already-seen compounds so sub-terms never partially annotate repeated compounds,
 *   capped at `maxPerBlock` (default `5` body / `2` heading). Short single-word glosses get
 *   `displayStyle: 'ruby'`; multi-word/long glosses & headings get `displayStyle: 'underline'` while
 *   keeping `seg.kind === 'ruby'` and `seg.ruby` intact.
 * - `mode === 'underline'`: same dedup & cap as `'smart'`, marking all terms `displayStyle: 'underline'`.
 * - `mode === 'all'`: annotates all non-overlapping longest-first matches without per-block dedup cap.
 */
export function annotateRubySegments(
  segments: RichSegment[],
  opts?: AnnotateRubyOptions,
): RichSegment[] {
  if (!segments || segments.length === 0) return segments;

  const mode: RubyTermMode = opts?.mode ?? 'smart';
  if (mode === 'off') {
    return stripRubySegments(segments);
  }

  // Normalize any previous auto-annotated ruby pass first so live mode switches (smart <-> underline <-> all) are idempotent
  const baseSegments = stripRubySegments(segments, true);

  // Quick bailout if no segment contains any Han character or explicit ruby
  const hasHan = baseSegments.some(
    (seg) =>
      (seg.kind === 'text' && HAN_RE.test(seg.text)) ||
      (seg.kind === 'glossary' && HAN_RE.test(seg.label)) ||
      seg.kind === 'ruby',
  );
  if (!hasHan) return baseSegments;

  const sourceLower = (opts?.sourceText ?? '').trim().toLowerCase();
  const hasSource = sourceLower.length > 0;
  const isHeading = Boolean(opts?.isHeading);
  const dedupPerBlock = mode === 'smart' || mode === 'underline';
  const maxPerBlock =
    mode === 'all'
      ? Number.POSITIVE_INFINITY
      : (opts?.maxPerBlock ?? (isHeading ? 2 : 5));

  const candidateIndex = buildCandidateIndex(opts?.glossaryMap);
  const seenTermIds = new Set<string>();
  const matchesBySegment = new Map<number, PendingMatch[]>();
  const allMatches: PendingMatch[] = [];
  let matchOrder = 0;

  // Scan every text segment longest-match-first
  for (let segIdx = 0; segIdx < baseSegments.length; segIdx += 1) {
    const seg = baseSegments[segIdx];
    if (seg.kind !== 'text' || !seg.text || !HAN_RE.test(seg.text)) continue;

    const text = seg.text;
    let i = 0;
    while (i < text.length) {
      const bucket = candidateIndex.get(text[i]);
      if (!bucket) {
        i += 1;
        continue;
      }

      let matchedCand: SurfaceCandidate | null = null;
      let alreadySeenSpanLen = 0;

      for (const cand of bucket) {
        const len = cand.surface.length;
        if (i + len > text.length) continue;
        if (!text.startsWith(cand.surface, i)) continue;

        if (cand.entry.strictBoundary && !passesStrictBoundary(text, i, i + len, cand.surface)) {
          continue;
        }

        const inSource = hasSource ? sourceContainsConcept(sourceLower, cand.entry) : false;
        if (cand.entry.requireSourceMatch && hasSource && !inSource) {
          continue;
        }

        // In smart/underline mode, if this compound term was already annotated in this block,
        // advance past the full compound so sub-terms (e.g. "注意力" inside 2nd "多头注意力") do not match!
        if (dedupPerBlock && seenTermIds.has(cand.entry.id)) {
          alreadySeenSpanLen = Math.max(alreadySeenSpanLen, len);
          break;
        }

        matchedCand = cand;
        break;
      }

      if (alreadySeenSpanLen > 0) {
        i += alreadySeenSpanLen;
        continue;
      }

      if (!matchedCand) {
        i += 1;
        continue;
      }

      const len = matchedCand.surface.length;
      const sourceMatched = hasSource
        ? sourceContainsConcept(sourceLower, matchedCand.entry)
        : false;

      if (dedupPerBlock) {
        seenTermIds.add(matchedCand.entry.id);
      }

      const pending: PendingMatch = {
        segIndex: segIdx,
        start: i,
        end: i + len,
        surface: matchedCand.surface,
        entry: matchedCand.entry,
        glossaryEntry: matchedCand.glossaryEntry,
        sourceMatched,
        order: matchOrder++,
      };
      allMatches.push(pending);
      let list = matchesBySegment.get(segIdx);
      if (!list) {
        list = [];
        matchesBySegment.set(segIdx, list);
      }
      list.push(pending);
      i += len;
    }
  }

  // Enforce maxPerBlock cap in 'smart'/'underline' mode, preferring source-grounded & glossary-linked terms
  let allowedOrders: Set<number> | null = null;
  if (allMatches.length > maxPerBlock) {
    const ranked = [...allMatches].sort((a, b) => {
      const aGloss = a.glossaryEntry ? 1 : 0;
      const bGloss = b.glossaryEntry ? 1 : 0;
      if (bGloss !== aGloss) return bGloss - aGloss;
      const aSrc = a.sourceMatched ? 1 : 0;
      const bSrc = b.sourceMatched ? 1 : 0;
      if (bSrc !== aSrc) return bSrc - aSrc;
      const aSpecific = a.surface.length >= 3 ? 1 : 0;
      const bSpecific = b.surface.length >= 3 ? 1 : 0;
      if (bSpecific !== aSpecific) return bSpecific - aSpecific;
      return a.order - b.order;
    });
    allowedOrders = new Set(ranked.slice(0, maxPerBlock).map((m) => m.order));
  }

  // Reconstruct segments, preserving citations/math untouched and enriching ruby/glossary segments with displayStyle
  const result: RichSegment[] = [];
  for (let segIdx = 0; segIdx < baseSegments.length; segIdx += 1) {
    const seg = baseSegments[segIdx];
    if (seg.kind === 'ruby') {
      result.push({
        ...seg,
        displayStyle: resolveSegmentDisplayStyle(seg.text, seg.ruby, mode, isHeading),
      });
      continue;
    }

    if (seg.kind === 'glossary') {
      const rubyCandidate = seg.entry?.term || seg.term;
      if (isValidRubyPair(seg.label, rubyCandidate)) {
        result.push({
          ...seg,
          ruby: rubyCandidate,
          displayStyle: resolveSegmentDisplayStyle(seg.label, rubyCandidate, mode, isHeading),
        });
      } else {
        result.push({
          ...seg,
          displayStyle: resolveSegmentDisplayStyle(
            seg.label || seg.term,
            seg.entry?.expansion || rubyCandidate,
            mode,
            isHeading,
          ),
        });
      }
      continue;
    }

    if (seg.kind !== 'text') {
      result.push(seg);
      continue;
    }

    const segMatches = (matchesBySegment.get(segIdx) ?? []).filter(
      (m) => !allowedOrders || allowedOrders.has(m.order),
    );
    if (segMatches.length === 0) {
      result.push(seg);
      continue;
    }

    let cursor = 0;
    for (const m of segMatches) {
      if (m.start > cursor) {
        result.push({ kind: 'text', text: seg.text.slice(cursor, m.start) });
      }
      const rubySeg: Extract<RichSegment, { kind: 'ruby' }> = {
        kind: 'ruby',
        text: m.surface,
        ruby: m.entry.en,
        termId: m.entry.id,
        displayStyle: resolveSegmentDisplayStyle(m.surface, m.entry.en, mode, isHeading),
      };
      if (m.glossaryEntry) {
        rubySeg.entry = m.glossaryEntry;
      }
      result.push(rubySeg);
      cursor = m.end;
    }
    if (cursor < seg.text.length) {
      result.push({ kind: 'text', text: seg.text.slice(cursor) });
    }
  }

  return result;
}
