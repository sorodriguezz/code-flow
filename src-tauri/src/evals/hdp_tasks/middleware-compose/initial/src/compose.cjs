function compose(middlewares) {
  return function run(ctx) {
    let index = 0;
    function next() {
      const middleware = middlewares[index++];
      if (!middleware) return;
      middleware(ctx, next);
    }
    next();
    return Promise.resolve();
  };
}

module.exports = { compose };
